FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NODE_EXTRA_CA_CERTS=/app/certs/russian_trusted_root_ca_pem.crt
FROM base AS build
COPY certs ./certs
RUN npm install --global pnpm@10.30.3
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN npm ci --prefix tests && node --test tests/stop-switches.test.cjs tests/supabase-endpoint.test.mjs tests/signed-stop-scope.test.mjs tests/customer-hardware-config.test.cjs
ARG REVISION
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_SUPABASE_COOKIE_NAME
ARG NEXT_PUBLIC_DEFAULT_ACTIVE_MODULES
ARG NEXT_PUBLIC_MAP_TILES
ENV NEXT_PUBLIC_SUPABASE_SAME_ORIGIN=true NEXT_PUBLIC_SUPABASE_URL=https://192.168.205.125
RUN --network=none node -e 'const e=process.env;if(!/^[a-f0-9]{40}$/.test(e.REVISION)||!e.NEXT_PUBLIC_SUPABASE_COOKIE_NAME||JSON.parse(Buffer.from(e.NEXT_PUBLIC_SUPABASE_ANON_KEY.split(".")[1],"base64url")).role!=="anon")throw Error("invalid browser inputs");require("fs").writeFileSync(`public/map/release-${e.REVISION}.json`,JSON.stringify({revision:e.REVISION}))' && pnpm run build && test -s .next/BUILD_ID && rm -rf .next/cache
FROM base AS production
ARG REVISION
LABEL org.opencontainers.image.source=https://github.com/remmark99/road-demo org.opencontainers.image.revision=$REVISION
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/next.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/assets ./assets
COPY --from=build /app/certs ./certs
COPY --from=build /app/public ./public
COPY --from=build /app/map.json /app/roads.json ./
EXPOSE 3000
CMD ["node","node_modules/next/dist/bin/next","start","-H","0.0.0.0","-p","3000"]
