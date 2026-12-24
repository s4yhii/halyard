FROM python:3.12.8-slim-bookworm
RUN useradd -r -u 10001 legacy
COPY legacy.py /opt/legacy/legacy.py
USER legacy
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
CMD ["python3", "/opt/legacy/legacy.py"]
