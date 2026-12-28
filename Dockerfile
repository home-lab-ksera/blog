# build 段の出力（静的ファイル）はアーキテクチャに依存しないので、build を走らせるマシンのまま動かす。
FROM --platform=$BUILDPLATFORM node:26.13.1-alpine AS build

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# 非 root（uid 101）で動く nginx。一時ファイルと pid は /tmp に置く。
FROM nginxinc/nginx-unprivileged:1.31.7-alpine

# ベースイメージのパッケージをビルド時点の修正版にする。
USER root
RUN apk upgrade --no-cache
USER 101

COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/public /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
