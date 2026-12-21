import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

const basePath = process.env.BASE_PATH ?? '';
if (basePath && !basePath.startsWith('/')) {
  throw new Error('BASE_PATH must start with /');
}

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter(),
      paths: { base: basePath as '' | `/${string}` }
    })
  ]
});
