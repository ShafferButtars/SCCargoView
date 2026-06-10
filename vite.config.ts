import { defineConfig } from 'vite';

// Dev runs at '/', but production builds are served by dadbot's WhiteNoise under
// /static/cargo/. import.meta.env.BASE_URL reflects this, so runtime fetches resolve
// correctly in both environments.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/static/cargo/' : '/',
}));
