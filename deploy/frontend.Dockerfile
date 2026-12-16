# Structable frontend (Next.js standalone server on :3000). Build context = repo root:
#   docker build -f deploy/frontend.Dockerfile --build-arg NEXT_PUBLIC_API_URL=... --build-arg NEXT_PUBLIC_GRPC_URL=... .
# NEXT_PUBLIC_* are compiled into the browser bundle, so they are build arguments.
FROM node:24-bookworm-slim AS build
RUN corepack enable
WORKDIR /src
# Dependencies first (layer cached across source changes). The image's workspace is structable alone,
# so other workspace projects (and their install scripts) stay out; versions come from the shared lockfile.
COPY pnpm-lock.yaml package.json ./
COPY structable/package.json structable/
RUN echo 'packages: ["structable"]' > pnpm-workspace.yaml
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter ./structable
COPY structable structable
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_GRPC_URL
ARG NEXT_PUBLIC_GIT_COMMITS
ARG NEXT_PUBLIC_GIT_BRANCH
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_GRPC_URL=$NEXT_PUBLIC_GRPC_URL \
    NEXT_PUBLIC_GIT_COMMITS=$NEXT_PUBLIC_GIT_COMMITS \
    NEXT_PUBLIC_GIT_BRANCH=$NEXT_PUBLIC_GIT_BRANCH \
    NEXT_OUTPUT_STANDALONE=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production
RUN cd structable && pnpm build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# Standalone output mirrors the workspace layout: the server lives at structable/server.js.
COPY --from=build /src/structable/.next/standalone ./
COPY --from=build /src/structable/.next/static ./structable/.next/static
COPY --from=build /src/structable/public ./structable/public
USER node
EXPOSE 3000
CMD ["node", "structable/server.js"]
