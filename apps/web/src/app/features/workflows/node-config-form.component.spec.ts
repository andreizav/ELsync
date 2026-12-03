import { buildConfig, configFields } from './node-config-form.component';

const SCHEMA = {
  type: 'object',
  required: ['folderId', 'quality'],
  properties: {
    folderId: { type: 'string', title: 'Папка' },
    quality: { type: 'integer', description: '1–100' },
    keepExif: { type: 'boolean' },
    format: { type: 'string', enum: ['jpeg', 'png'] },
    advanced: { type: 'object' },
  },
};

describe('NodeConfigForm: поля из configSchema', () => {
  it('строит поля по типам, enum и required', () => {
    const fields = configFields(SCHEMA);
    expect(fields.map((f) => [f.key, f.type, f.required])).toEqual([
      ['folderId', 'string', true],
      ['quality', 'integer', true],
      ['keepExif', 'boolean', false],
      ['format', 'enum', false],
      ['advanced', 'json', false],
    ]);
    expect(fields[0]?.title).toBe('Папка');
    expect(fields[3]?.options).toEqual(['jpeg', 'png']);
    expect(configFields(null)).toEqual([]);
    expect(configFields({ type: 'object' })).toEqual([]);
  });

  it('собирает config, сохраняет ключи вне схемы и валидирует числа/JSON/required', () => {
    const fields = configFields(SCHEMA);
    const ok = buildConfig(
      fields,
      { folderId: ' abc ', quality: '80', keepExif: true, format: '', advanced: '{"a":1}' },
      { folderId: 'old', extra: 'keep', format: 'png' },
    );
    expect(ok.invalid).toEqual([]);
    expect(ok.config).toEqual({
      folderId: 'abc',
      quality: 80,
      keepExif: true,
      advanced: { a: 1 },
      extra: 'keep',
    });

    const bad = buildConfig(
      fields,
      { folderId: '', quality: '1.5', keepExif: false, format: 'jpeg', advanced: '{oops' },
      {},
    );
    expect(bad.invalid.sort()).toEqual(['advanced', 'folderId', 'quality']);
  });
});
