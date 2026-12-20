export const DEFAULT_APP_NAME = 'Mi México en la Panza';

const configuredAppName = process.env.REACT_APP_APP_NAME?.trim();

export const appName = configuredAppName || DEFAULT_APP_NAME;
