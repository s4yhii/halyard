FROM python:3.12.8-slim-bookworm
WORKDIR /opt/infra
COPY *.py ./
RUN mkdir -p /evidence
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
