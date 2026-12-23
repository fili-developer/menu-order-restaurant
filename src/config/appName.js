export const DEFAULT_APP_NAME = 'Tacos Sahuayo';

const configuredAppName = process.env.REACT_APP_APP_NAME?.trim();

export const appName = configuredAppName || DEFAULT_APP_NAME;
