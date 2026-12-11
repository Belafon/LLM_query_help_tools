const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

module.exports = { isUuid: value => typeof value === 'string' && UUID.test(value) };
