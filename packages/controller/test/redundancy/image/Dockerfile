FROM node:22-slim
RUN apt-get update -qq && apt-get install -y -qq iproute2 iputils-arping iputils-ping procps redis-server socat >/dev/null
COPY --chown=node install /opt/iobroker
COPY pair /pair
COPY packages /packages
# there is no internet, and npm would wait for it
ENV npm_config_registry=http://172.30.0.20:8080/npm/
WORKDIR /opt/iobroker
ENTRYPOINT ["/pair/entrypoint.sh"]
