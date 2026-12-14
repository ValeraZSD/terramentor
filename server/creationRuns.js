// The AI project creations running right now, read by the creation routes and by the chat.

// In-flight AI generations by projectId, so the cancel endpoint can abort a
// running generation (the model request and the phase loop) rather than only
// disconnecting the SSE stream.
const activeGenerations = new Map();

export { activeGenerations };
