# Build for the Windows and phone apps (vite build --mode app). VITE_SERVER_URLS can be set by CI.
VITE_APP_SHELL=1
# The shop server: on the shop network first, then from anywhere through the Cloudflare Tunnel.
VITE_SERVER_URLS=http://192.168.1.24/api,https://app.jeepcity-system.com/api
