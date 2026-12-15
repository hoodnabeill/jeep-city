# Build for the Windows and phone apps (vite build --mode app). VITE_SERVER_URLS can be set by CI.
VITE_APP_SHELL=1
# The shop server: on the shop network first (https, its own name; see deploy/README.md), then from anywhere through
# the Cloudflare Tunnel. Plain http to another device is never used (passwords would travel in the clear).
VITE_SERVER_URLS=https://lan.jeepcity-system.com/api,https://app.jeepcity-system.com/api
