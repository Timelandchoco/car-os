FROM node:22-alpine
WORKDIR /app
COPY index.cjs .
COPY public ./public
USER node
EXPOSE 8080
CMD ["node","index.cjs"]
