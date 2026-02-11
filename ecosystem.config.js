module.exports = {
  apps: [
    {
      name: "voice-agent",
      script: "server.js",
      instances: 1, // Single instance (in-memory state prevents clustering)
      exec_mode: "fork",
      max_memory_restart: "256M",
      env: {
        NODE_ENV: "development",
        PORT: 3000
      },
      env_production: {
        NODE_ENV: "production",
        PORT: 3000
      }
    }
  ]
};
