# The CI builds the image of the API from this file. The base image is pinned by digest.
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY . .
USER node
# the port comes from the environment variable PORT
CMD ["node", "src/start.ts"]
