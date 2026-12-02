FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
# npm and npx aren't needed at runtime, removing them shrinks the image and its attack surface
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
# Pull in Alpine's security fixes even when the node:22-alpine image hasn't been rebuilt yet
RUN apk upgrade --no-cache
USER node
EXPOSE 4000
CMD ["node", "src/index.js"]