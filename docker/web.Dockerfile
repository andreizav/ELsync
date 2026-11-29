# syntax=docker/dockerfile:1
# elsync web — nginx раздаёт собранный Angular SPA из примонтированного репозитория
# и проксирует /api, /socket.io и /preview в server:3000.
FROM nginx:alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
