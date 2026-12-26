FROM node:22-slim
RUN apt-get update -qq && apt-get install -y -qq iproute2 iputils-arping iputils-ping procps >/dev/null
COPY --chown=node install /opt/iobroker
COPY pair /pair
WORKDIR /opt/iobroker
ENTRYPOINT ["/pair/entrypoint.sh"]
