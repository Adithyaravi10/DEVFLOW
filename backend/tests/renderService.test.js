jest.mock('axios');
jest.mock('../services/settingsService', () => ({
  getRenderApiKey: jest.fn(),
  saveRenderApiKey: jest.fn(),
  removeRenderApiKey: jest.fn(),
}));

const axios = require('axios');
const settingsService = require('../services/settingsService');
const renderService = require('../services/renderService');

const RENDER_KEY = 'rnd_test_1234567890abcdefghijklmnop';

beforeEach(() => {
  jest.clearAllMocks();
  settingsService.getRenderApiKey.mockResolvedValue({ apiKey: RENDER_KEY, source: 'settings' });
});

describe('Render service', () => {
  test('verifyConnection calls /owners with Bearer auth', async () => {
    axios.mockImplementation(async (config) => {
      expect(config.url).toBe('https://api.render.com/v1/owners');
      expect(config.headers.Authorization).toBe(`Bearer ${RENDER_KEY}`);
      return { data: [{ id: 'tea-1', name: 'Workspace' }] };
    });
    const result = await renderService.verifyConnection();
    expect(result).toMatchObject({ connected: true, owners: 1, ownerId: 'tea-1' });
  });

  test('createWebService enforces free plan and normalizes Docker Hub image', async () => {
    axios.mockImplementation(async (config) => {
      if (config.url.endsWith('/owners')) {
        return { data: [{ id: 'tea-1', name: 'Workspace' }] };
      }
      expect(config.url).toBe('https://api.render.com/v1/services');
      expect(config.data.serviceDetails.plan).toBe('free');
      expect(config.data.image.imagePath).toBe('docker.io/adithya/app:latest');
      return { data: { service: { id: 'srv-1', name: 'app', serviceDetails: { url: 'https://app.onrender.com' } }, deployId: 'dep-1' } };
    });
    const result = await renderService.createWebService({ name: 'app', image: 'adithya/app:latest' });
    expect(result.service.id).toBe('srv-1');
    expect(result.deployId).toBe('dep-1');
    await expect(renderService.createWebService({ name: 'app', image: 'adithya/app:latest', plan: 'starter' })).rejects.toMatchObject({ status: 400 });
  });

  test('triggerDeploy posts imageUrl and maps errors', async () => {
    axios.mockImplementation(async (config) => {
      expect(config.url).toBe('https://api.render.com/v1/services/srv-1/deploys');
      expect(config.data.imageUrl).toBe('docker.io/adithya/app:v2');
      return { data: { deploy: { id: 'dep-2', status: 'created' } } };
    });
    const result = await renderService.triggerDeploy('srv-1', { imageUrl: 'adithya/app:v2' });
    expect(result.deploy).toMatchObject({ id: 'dep-2', status: 'created' });

    axios.mockImplementation(async () => {
      throw { response: { status: 401, data: { message: 'bad key' } } };
    });
    await expect(renderService.triggerDeploy('srv-1')).rejects.toMatchObject({ status: 401 });
  });

  test('getService returns status and url', async () => {
    axios.mockImplementation(async () => ({ data: { id: 'srv-1', name: 'app', serviceDetails: { url: 'https://app.onrender.com', plan: 'free' } } }));
    const result = await renderService.getService('srv-1');
    expect(result.service).toMatchObject({ id: 'srv-1', url: 'https://app.onrender.com', plan: 'free' });
  });

  test('fails with 400 when Render is not configured', async () => {
    settingsService.getRenderApiKey.mockResolvedValue({ apiKey: null, source: 'none' });
    await expect(renderService.verifyConnection()).rejects.toMatchObject({ status: 400 });
    expect(axios).not.toHaveBeenCalled();
  });
});
