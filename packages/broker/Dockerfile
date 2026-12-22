# The broker's image: the published package and nothing else. README.md says
# how to deploy it. Holds no secrets: the keys are set as the host's secrets
# at runtime.
FROM node:26.13.1-slim

# The @tx-factory/broker version to run, the same as the project's other
# @tx-factory packages.
ARG VERSION
ENV NODE_ENV=production
WORKDIR /broker
RUN test -n "$VERSION" \
  && npm install --ignore-scripts --no-audit --no-fund "@tx-factory/broker@$VERSION"

USER node
EXPOSE 8787
CMD ["node", "node_modules/@tx-factory/broker/dist/server.js"]
