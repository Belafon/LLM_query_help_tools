// An error whose message is a clear sentence for the user. Other errors are bugs or come from outside.
class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

module.exports = UserError;
