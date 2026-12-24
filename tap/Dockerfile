FROM node:22.12.0-bookworm-slim
COPY tap.js /opt/tap/tap.js
RUN mkdir -p /evidence
CMD ["node", "/opt/tap/tap.js"]
