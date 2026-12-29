import { io } from 'socket.io-client';

// Local development keeps Socket.IO. Hosted production builds default to HTTP refresh.
export const socketEnabled = import.meta.env.DEV || import.meta.env.VITE_ENABLE_SOCKET === 'true';

export const socket = socketEnabled
  ? io({ path: '/socket.io', autoConnect: true, transports: ['websocket', 'polling'] })
  : null;
