FROM nginx:1.29-alpine
RUN rm -f /etc/nginx/conf.d/default.conf && mkdir -p /etc/nginx/djarr /var/www/certbot
COPY locations.conf http.conf https.conf.template /etc/nginx/djarr/
COPY 40-djarr.sh /docker-entrypoint.d/40-djarr.sh
EXPOSE 80 443
