FROM node:22.12.0-bookworm-slim
# /srv/vault and /srv/layers must be owned like in the app image: named-volume copy-up takes ownership from
# whichever container is created last while the volume is still empty, and compose creates them in parallel.
COPY worker.js entrypoint.sh /opt/halyard/
COPY thumbnailer /opt/halyard/bin/thumbnailer
RUN chmod 0755 /opt/halyard/entrypoint.sh /opt/halyard/bin/thumbnailer && mkdir -p /srv/vault /srv/layers && chown node:node /srv/vault /srv/layers
ENV VAULT_ROOT=/srv/vault LAYER_ROOT=/srv/layers PORT=9000
USER root
EXPOSE 9000
ENTRYPOINT ["/opt/halyard/entrypoint.sh"]
