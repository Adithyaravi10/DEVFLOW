import { io } from 'socket.io-client';

// Same origin: Vite proxies /socket.io to the backend in development.
export const socket = io({ path: '/socket.io', autoConnect: true, transports: ['websocket', 'polling'] });
