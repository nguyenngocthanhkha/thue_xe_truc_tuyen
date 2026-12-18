class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

function validateEnv(env = process.env) {
  const requiredNames = ['MONGODB_URI', 'JWT_SECRET'];
  const missingNames = requiredNames.filter(
    (name) => typeof env[name] !== 'string' || env[name].trim() === ''
  );

  if (missingNames.length > 0) {
    throw new ConfigurationError(`Thiếu biến môi trường bắt buộc: ${missingNames.join(', ')}`);
  }

  let port = 5000;
  if (env.PORT !== undefined) {
    const parsedPort = Number(env.PORT);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      throw new ConfigurationError('PORT phải là số nguyên từ 1 đến 65535');
    }
    port = parsedPort;
  }

  return {
    mongodbUri: env.MONGODB_URI.trim(),
    jwtSecret: env.JWT_SECRET,
    port,
  };
}

module.exports = { ConfigurationError, validateEnv };
