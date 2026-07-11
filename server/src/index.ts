import { createApp } from './app.js';
import { env } from './env.js';

const app = createApp();
app.listen(env.port, () => {
  console.log(`Cricket league API listening on :${env.port}`);
});
