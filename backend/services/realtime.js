let io = null;

function setIO(server) {
  io = server;
}

function getIO() {
  return io;
}

/** Broadcast a real-time event to every connected dashboard client. */
function emit(event, payload) {
  if (io) io.emit(event, payload);
}

module.exports = { setIO, getIO, emit };
