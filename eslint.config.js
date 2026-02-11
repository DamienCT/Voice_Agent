const js = require("@eslint/js");

module.exports = [
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: {
        // Node.js globals
        require: "readonly",
        module: "readonly",
        exports: "readonly",
        process: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        console: "readonly",
        Buffer: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        URL: "readonly",
        fetch: "readonly",
        AbortController: "readonly",
        AbortSignal: "readonly",
        crypto: "readonly"
      }
    },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": "off",
      "no-empty": ["error", { allowEmptyCatch: true }]
    }
  },
  {
    files: ["public/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        // Browser globals
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
        console: "readonly",
        fetch: "readonly",
        Audio: "readonly",
        EventSource: "readonly",
        RTCPeerConnection: "readonly",
        URLSearchParams: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        Map: "readonly",
        Set: "readonly",
        AbortSignal: "readonly"
      }
    }
  },
  {
    files: ["public/app.js"],
    languageOptions: {
      globals: {
        // Constants from public/constants.js (loaded before app.js)
        USER_CONTEXT_WINDOW_MS: "readonly",
        DELEGATION_DEDUP_MS: "readonly",
        AGENT_DUPLICATE_WINDOW_MS: "readonly",
        N8N_SPEAK_CHAR_LIMIT: "readonly",
        STALE_RESPONSE_MS: "readonly",
        STALE_SPEAKING_MS: "readonly",
        MAX_HISTORY_LENGTH: "readonly",
        RECENT_TURN_WINDOW_MS: "readonly",
        RECENT_AGENT_SAY_DEDUP_MS: "readonly",
        RECENT_ACCEPTED_SAY_DEDUP_MS: "readonly",
        USER_TURN_DEDUP_MS: "readonly",
        SPEAK_QUEUE_DRAIN_MS: "readonly"
      }
    }
  },
  {
    ignores: ["node_modules/", "dist/", "coverage/"]
  }
];
