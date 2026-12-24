FROM python:3.12.8-slim-bookworm
RUN mkdir -p /srv/library/public && printf 'Halyard employee handbook (2026 edition)\n' > /srv/library/public/handbook-2026.txt \
    && printf 'Expenses policy: submit within 30 days.\n' > /srv/library/public/expenses-policy.txt \
    && printf 'Remote work policy.\n' > /srv/library/public/remote-work.txt
COPY docs.py /opt/docs/docs.py
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
CMD ["python3", "/opt/docs/docs.py"]
