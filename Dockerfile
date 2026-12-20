FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public
ENV PORT=8080 HYPERCANVAS_DEFAULT_DATA=/data
VOLUME /data
EXPOSE 8080
CMD ["node", "server.js"]
