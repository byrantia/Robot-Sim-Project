const { io } = require('socket.io-client');

const socket = io('http://localhost:3000', {
  reconnection: false,
  auth: { client: 'api-example' }
});

const api = (event, data = {}) => socket.timeout(5000).emitWithAck(event, data);

socket.on('connect', async () => {
  console.log('Connected:', socket.id);
  try {
    const maps = await api('map:list');
    console.log('map:list response:', maps);

    const robots = await api('robot:list');
    console.log('robot:list response:', robots);
  } catch (error) {
    console.error('API transport error:', error.message);
  } finally {
    socket.disconnect();
  }
});

socket.on('connect_error', (error) => {
  console.error('Could not connect:', error.message);
  socket.disconnect();
});