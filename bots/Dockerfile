FROM mcr.microsoft.com/playwright:v1.49.1-noble
WORKDIR /bot
COPY package.json ./
RUN npm install --no-audit --no-fund && mkdir -p /evidence
COPY bot.mjs ./
CMD ["node", "bot.mjs"]
