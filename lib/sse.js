// SSE (Server-Sent Events) management extracted from server.js

const sseClientsByConversation = new Map();
const pendingSseEvents = new Map(); // conversationId → Array<{event, payload, ts}>

let logFn = () => {};

function setLogger(fn) {
  logFn = fn;
}

function getConversationSseClientCount(conversationId) {
  const set = sseClientsByConversation.get(conversationId);
  return set ? set.size : 0;
}

function getTotalSseClientCount() {
  let total = 0;
  for (const set of sseClientsByConversation.values()) {
    total += set.size;
  }
  return total;
}

function addSseClient(conversationId, res) {
  if (!sseClientsByConversation.has(conversationId)) {
    sseClientsByConversation.set(conversationId, new Set());
  }
  sseClientsByConversation.get(conversationId).add(res);
  logFn("info", "sse-client-added", {
    conversation_id: conversationId,
    conversation_clients: getConversationSseClientCount(conversationId),
    total_clients: getTotalSseClientCount()
  });
}

function removeSseClient(conversationId, res) {
  const set = sseClientsByConversation.get(conversationId);
  if (!set) return;
  set.delete(res);
  logFn("info", "sse-client-removed", {
    conversation_id: conversationId,
    conversation_clients: getConversationSseClientCount(conversationId),
    total_clients: getTotalSseClientCount()
  });
  if (set.size === 0) {
    sseClientsByConversation.delete(conversationId);
  }
}

function pushSseEvent(conversationId, event, payload) {
  const set = sseClientsByConversation.get(conversationId);
  const data = JSON.stringify(payload);

  if (set && set.size > 0) {
    let delivered = 0;
    for (const client of set) {
      try {
        client.write(`event: ${event}\ndata: ${data}\n\n`);
        if (typeof client.flush === "function") client.flush();
        delivered++;
      } catch (_e) {
        set.delete(client);
      }
    }
    logFn("info", "sse-event-pushed", {
      conversation_id: conversationId,
      event,
      delivered,
      total_clients: set.size
    });
  } else {
    // Queue event for when client connects
    if (!pendingSseEvents.has(conversationId)) {
      pendingSseEvents.set(conversationId, []);
    }
    pendingSseEvents.get(conversationId).push({ event, payload, ts: Date.now() });
    logFn("info", "sse-event-queued", {
      conversation_id: conversationId,
      event,
      queue_size: pendingSseEvents.get(conversationId).length
    });
  }
}

module.exports = {
  sseClientsByConversation,
  pendingSseEvents,
  setLogger,
  getConversationSseClientCount,
  getTotalSseClientCount,
  addSseClient,
  removeSseClient,
  pushSseEvent
};
