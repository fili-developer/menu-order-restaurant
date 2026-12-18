export const DEFAULT_APP_NAME = 'Juniper Table & Kitchen';

const configuredAppName = process.env.REACT_APP_APP_NAME?.trim();

export const appName = configuredAppName || DEFAULT_APP_NAME;
