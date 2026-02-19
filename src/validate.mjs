const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

export function validateConfig(config) {
  const errors = [];

  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return ["Config must be an object."];
  }

  if (!Array.isArray(config.routes) || config.routes.length === 0) {
    errors.push("Config must contain a non-empty routes array.");
    return errors;
  }

  if (config.global !== undefined && !isPlainObject(config.global)) {
    errors.push("global must be an object.");
  }

  if (isPlainObject(config.global) && config.global.cors !== undefined) {
    errors.push(...validateCorsConfig(config.global.cors, "global.cors"));
  }

  config.routes.forEach((route, index) => {
    const prefix = `routes[${index}]`;

    if (!route || typeof route !== "object" || Array.isArray(route)) {
      errors.push(`${prefix} must be an object.`);
      return;
    }

    if (typeof route.method !== "string" || !HTTP_METHODS.has(route.method.toUpperCase())) {
      errors.push(`${prefix}.method must be one of ${Array.from(HTTP_METHODS).join(", ")}.`);
    }

    if (typeof route.path !== "string" || !route.path.startsWith("/")) {
      errors.push(`${prefix}.path must be a string starting with '/'.`);
    }

    if (!route.response || typeof route.response !== "object") {
      errors.push(`${prefix}.response must be an object.`);
    } else {
      if (route.response.status !== undefined && !isPositiveInteger(route.response.status)) {
        errors.push(`${prefix}.response.status must be a positive integer.`);
      }

      const hasInlineBody = Object.hasOwn(route.response, "body");
      const hasBodyFrom = typeof route.response.bodyFrom === "string";
      if (!hasInlineBody && !hasBodyFrom) {
        errors.push(`${prefix}.response must include either body or bodyFrom.`);
      }
    }

    if (route.auth && typeof route.auth === "object") {
      const mode = route.auth.mode;
      if (mode && !["none", "bearer", "apiKey"].includes(mode)) {
        errors.push(`${prefix}.auth.mode must be one of none, bearer, apiKey.`);
      }
    }

    if (route.latencyMs !== undefined && !isLatencyArray(route.latencyMs)) {
      errors.push(`${prefix}.latencyMs must be [min, max] non-negative integers with min <= max.`);
    }

    if (route.pagination !== undefined) {
      if (!route.pagination || typeof route.pagination !== "object") {
        errors.push(`${prefix}.pagination must be an object.`);
      } else if (!route.pagination.type || !["offset", "cursor"].includes(route.pagination.type)) {
        errors.push(`${prefix}.pagination.type must be offset or cursor.`);
      }
    }

    if (route.errors !== undefined) {
      if (!Array.isArray(route.errors)) {
        errors.push(`${prefix}.errors must be an array.`);
      } else {
        route.errors.forEach((entry, errIndex) => {
          if (!entry || typeof entry !== "object") {
            errors.push(`${prefix}.errors[${errIndex}] must be an object.`);
            return;
          }

          if (!isPositiveInteger(entry.status)) {
            errors.push(`${prefix}.errors[${errIndex}].status must be a positive integer.`);
          }

          if (typeof entry.probability !== "number" || entry.probability < 0 || entry.probability > 1) {
            errors.push(`${prefix}.errors[${errIndex}].probability must be between 0 and 1.`);
          }
        });
      }
    }
  });

  return errors;
}

function validateCorsConfig(cors, path) {
  const errors = [];

  if (typeof cors === "boolean") {
    return errors;
  }

  if (!isPlainObject(cors)) {
    errors.push(`${path} must be a boolean or object.`);
    return errors;
  }

  if (cors.enabled !== undefined && typeof cors.enabled !== "boolean") {
    errors.push(`${path}.enabled must be a boolean.`);
  }

  if (cors.origin !== undefined && !isOriginConfig(cors.origin)) {
    errors.push(`${path}.origin must be a string or a string array.`);
  }

  if (cors.methods !== undefined && !isStringArray(cors.methods)) {
    errors.push(`${path}.methods must be an array of strings.`);
  }

  if (cors.headers !== undefined && !isStringArray(cors.headers)) {
    errors.push(`${path}.headers must be an array of strings.`);
  }

  if (cors.exposedHeaders !== undefined && !isStringArray(cors.exposedHeaders)) {
    errors.push(`${path}.exposedHeaders must be an array of strings.`);
  }

  if (cors.credentials !== undefined && typeof cors.credentials !== "boolean") {
    errors.push(`${path}.credentials must be a boolean.`);
  }

  if (cors.maxAge !== undefined && (!Number.isInteger(cors.maxAge) || cors.maxAge < 0)) {
    errors.push(`${path}.maxAge must be a non-negative integer.`);
  }

  return errors;
}

export function validateData(value, schema, path = "request") {
  const errors = [];
  validateRecursive(value, schema, path, errors);
  return errors;
}

function validateRecursive(value, schema, path, errors) {
  if (typeof schema === "string") {
    validateTypeString(value, schema, path, errors);
    return;
  }

  if (Array.isArray(schema)) {
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array.`);
      return;
    }

    if (schema.length === 1) {
      value.forEach((item, index) => validateRecursive(item, schema[0], `${path}[${index}]`, errors));
    }

    return;
  }

  if (schema && typeof schema === "object") {
    if (!isPlainObject(value)) {
      errors.push(`${path} must be an object.`);
      return;
    }

    for (const [key, childSchema] of Object.entries(schema)) {
      const expected = typeof childSchema === "string" ? childSchema : null;
      const optional = expected ? expected.endsWith("?") : false;
      const currentPath = `${path}.${key}`;

      if (!Object.hasOwn(value, key) || value[key] === undefined || value[key] === null) {
        if (!optional) {
          errors.push(`${currentPath} is required.`);
        }
        continue;
      }

      validateRecursive(value[key], childSchema, currentPath, errors);
    }

    return;
  }

  errors.push(`${path} has an unsupported schema type.`);
}

function validateTypeString(value, typeText, path, errors) {
  const optional = typeText.endsWith("?");
  const normalized = optional ? typeText.slice(0, -1) : typeText;

  if ((value === undefined || value === null) && optional) {
    return;
  }

  if (normalized.endsWith("[]")) {
    const itemType = normalized.slice(0, -2);
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array.`);
      return;
    }

    value.forEach((entry, index) => validateTypeString(entry, itemType, `${path}[${index}]`, errors));
    return;
  }

  if (normalized === "any") {
    return;
  }

  switch (normalized) {
    case "string":
      if (typeof value !== "string") {
        errors.push(`${path} must be a string.`);
      }
      break;
    case "number":
      if (typeof value !== "number" || Number.isNaN(value)) {
        errors.push(`${path} must be a number.`);
      }
      break;
    case "boolean":
      if (typeof value !== "boolean") {
        errors.push(`${path} must be a boolean.`);
      }
      break;
    case "array":
      if (!Array.isArray(value)) {
        errors.push(`${path} must be an array.`);
      }
      break;
    case "object":
      if (!isPlainObject(value)) {
        errors.push(`${path} must be an object.`);
      }
      break;
    default:
      errors.push(`${path} uses unsupported type '${normalized}'.`);
      break;
  }
}

function isPlainObject(input) {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isLatencyArray(value) {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((entry) => Number.isInteger(entry) && entry >= 0) &&
    value[0] <= value[1]
  );
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isOriginConfig(value) {
  return typeof value === "string" || isStringArray(value);
}
