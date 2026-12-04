// PM2 process file:  pm2 start deploy/ecosystem.config.cjs && pm2 save
// Secrets live in backend/.env (read by the backend at start), never in this file.
module.exports = {
  apps: [
    {
      name: 'focusflow-api',
      cwd: `${__dirname}/../backend`,
      script: 'src/server.js',
      instances: 1, // the video-processing queue and LINE background work are in-process
      exec_mode: 'fork',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '1G',
      kill_timeout: 10000,
      time: true,
    },
  ],
};
