# ---- Build stage: install everything, generate the Prisma client, compile TypeScript
FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/
COPY prisma.config.ts ./

RUN npm ci

COPY . .

RUN npm run build

# ---- Runtime stage: production dependencies + compiled output only
FROM node:22-alpine

ENV NODE_ENV=production

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/
COPY prisma.config.ts ./

# postinstall runs "prisma generate" against the copied schema
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist

EXPOSE 5000

# Applies pending migrations, then starts the API
CMD ["npm", "start"]
