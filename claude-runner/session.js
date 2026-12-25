// One Claude session: its process, its state and everything that the page must know about it
const fs = require('fs');
const { EventEmitter } = require('events');
const { isDeepStrictEqual } = require('util');
const { createConversation, mergeLiveMessages } = require('./pageMessages');
const { createRequests } = require('./requests');
const { createPromptInput } = require('./promptInput');
const { transcriptPath, readNewestPage, readTranscriptPage, readFirstRequestTokens } = require('./transcript');
const { toUsage, toCompactedUsage, cacheMinutesOf } = require('./usage');
const { buildOptions, DEFAULT_MODEL, defaultEffortOf, withStartEfforts } = require('./claudeOptions');
const { describeFailedAnswer, describeFailedResult, describeLostProcess, isLoginProblem } = require('./failures');
const UserError = require('./userError');
const { replaceBackgroundTasks, addTaskProgress } = require('./backgroundTasks');

const FIRST_PAGE_SIZE = 50;
const LIVE_MESSAGES_KEPT = 200;
const CLIENT_IDS_KEPT = 100;

const OPEN_ELSEWHERE = 'This session is open in a terminal or VS Code. Type /exit there to continue here.';
const WORKS_IN_TWO_PLACES = 'This session was opened in a terminal or VS Code while Claude still works here. Wait until Claude is finished here and type /exit there. Then send your prompt again.';
const NOT_READ = 'Claude ended before it read your prompt, so the prompt was not sent.';
const OPEN_STATE_UNKNOWN = 'Claude did not say whether this session is open in a terminal. Try again.';
// They would end the process or continue under a new session id that the page does not know
const IMPOSSIBLE_COMMAND = /^\s*\/(clear|reset|new|exit|quit)\b/;
// Claude Code runs a command such as /context only at the very start, and gives the text after a space to the model.
// "/c/Users" is a folder and no command.
const SPACE_BEFORE_COMMAND = /^\s+(?=\/[\w:-]+(\s|$))/;

// `saved` is the part that survives a restart of the runner:
// { cwd, additionalDirectories, mode, model, effort, title, isStartedHere, isWorking, isInterrupted, clientIds }
// `services` are { query, listOpenSessions, projectsDir, extraOptions, idleMs, save, log }
class Session extends EventEmitter {
  constructor(id, saved, services) {
    super();
    this.id = id;
    this.saved = saved;
    this.services = services;
    this.filePath = transcriptPath(services.projectsDir, saved.cwd, id);

    this.process = null;
    this.lastProcessId = null;
    this.isStarting = false;
    this.isWorking = false;
    this.lastError = null;
    this.waitingPrompts = new Map();
    this.backgroundTasks = [];
    this.conversation = createConversation({ isLive: true });
    this.usage = null;
    this.isOpenElsewhere = false;
    // The conversation went on in another process, and the one of the runner does not know that part
    this.isOutdated = false;
    this.processEndedAt = 0;
    this.sentState = null;
    this.requests = createRequests({
      onRequest: request => {
        this.send({ type: 'request', ...request });
        this.changed();
      },
      onDone: requestId => {
        this.send({ type: 'requestDone', requestId });
        this.changed();
      }
    });
  }

  // ---------- what the page sees ----------

  get state() {
    if (this.requests.list().length) return 'waitingForYou';
    if (this.isStarting) return 'starting';
    if (this.isWorking) return 'working';
    if (this.saved.isInterrupted) return 'interrupted';
    return this.lastError ? 'failed' : 'idle';
  }

  // A session without its own effort follows the settings of Claude Code, like in a terminal. One that was started here
  // follows the defaults of this app first.
  get effort() {
    if (this.saved.effort) return this.saved.effort;
    const settings = this.services.readEffortSettings();
    return defaultEffortOf(this.saved.isStartedHere ? withStartEfforts(settings) : settings, this.saved.model || DEFAULT_MODEL);
  }

  describe() {
    const [request] = this.requests.list();
    return {
      state: this.state,
      mode: this.saved.mode,
      model: this.saved.model || null,
      effort: this.effort,
      waitingFor: request ? request.kind : null,
      lastError: this.lastError,
      queued: [...this.waitingPrompts.values()].filter(prompt => prompt.isQueued).length,
      openElsewhere: this.isOpenElsewhere,
      backgroundTasks: this.backgroundTasks,
      usage: this.usage
    };
  }

  send(event) {
    this.emit('event', event);
  }

  sendMessages(messages) {
    messages.forEach(message => this.send({ type: 'message', message }));
  }

  changed() {
    this.updateIdleTimer();
    if (this.saved.isWorking !== this.isWorking) {
      this.saved.isWorking = this.isWorking;
      this.services.save();
    }
    // Claude sends many messages that change nothing for the page
    const state = this.describe();
    if (isDeepStrictEqual(state, this.sentState)) return;
    this.sentState = state;
    this.send({ type: 'state', ...state });
  }

  hasTranscript() {
    return fs.existsSync(this.filePath);
  }

  async readNewestMessages() {
    if (!this.hasTranscript()) {
      if (!this.saved.isStartedHere) throw new UserError('This session does not exist in this folder.', 404);
      return { messages: this.conversation.list(), hasOlder: false };
    }
    const page = await readNewestPage(this.filePath, FIRST_PAGE_SIZE);
    if (!this.process) {
      this.usage = page.usage;
      this.saved.model = page.model || this.saved.model;
    }
    return { messages: mergeLiveMessages(page.messages, this.conversation.list(), this.waitingPrompts), hasOlder: page.hasOlder };
  }

  async readOlderMessages({ before, limit }) {
    if (!this.hasTranscript()) return { messages: [], hasOlder: false };
    const { messages, hasOlder } = await readTranscriptPage(this.filePath, { before, limit });
    return { messages, hasOlder };
  }

  // ---------- what the page does ----------

  async prompt({ text: typed, clientId, images = [] }) {
    if (this.saved.clientIds.includes(clientId)) return;
    const text = typed.replace(SPACE_BEFORE_COMMAND, '');
    if (IMPOSSIBLE_COMMAND.test(text)) throw new UserError('This command is not possible here. Close this session or start a new one instead.');
    // Noted before anything is awaited, so that a second copy of the prompt cannot pass
    this.saved.clientIds = [...this.saved.clientIds, clientId].slice(-CLIENT_IDS_KEPT);
    try {
      await this.startProcess();
    } catch (error) {
      this.forgetPrompt(clientId);
      throw error;
    }
    const content = [
      ...images.map(({ mediaType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } })),
      { type: 'text', text }
    ];
    const prompt = { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: clientId };
    this.waitingPrompts.set(clientId, { isQueued: this.isWorking });
    this.isWorking = true;
    this.saved.isInterrupted = false;
    this.lastError = null;
    this.services.save();
    this.lastMessageAt = new Date().toISOString();
    this.input.add(prompt);
    this.sendMessages(this.conversation.add(prompt));
    this.changed();
  }

  forgetPrompt(clientId) {
    this.saved.clientIds = this.saved.clientIds.filter(id => id !== clientId);
  }

  answer(requestId, answer) {
    this.requests.answer(requestId, answer);
  }

  async stop() {
    if (this.process) await this.process.interrupt();
  }

  async setMode(mode) {
    const answer = this.process && await this.process.setPermissionMode(mode);
    this.saved.mode = (answer && answer.mode) || mode;
    this.services.save();
    this.changed();
  }

  // A running Claude uses it from its next answer on, a stopped one when it starts again
  async setEffort(effort) {
    // A closing process takes no more settings, and the next one starts with the saved effort
    if (this.process && !this.isClosing) await this.process.applyFlagSettings({ effortLevel: effort });
    this.saved.effort = effort;
    this.services.save();
    this.changed();
  }

  async close() {
    if (this.processStart) await this.processStart.catch(() => {});
    if (!this.process) return;
    this.endProcess();
    await this.processEnd;
  }

  // ---------- the same session in another process ----------

  // `openSessions` is the answer of listOpenSessions. It also has the runner's own process, until a moment after it ended.
  noteOpenElsewhere(openSessions) {
    const own = [this.process && this.process.pid, this.lastProcessId];
    const { pids = [] } = openSessions.get(this.id) || {};
    this.isOpenElsewhere = pids.some(pid => !own.includes(pid));
    if (this.process && this.isOpenElsewhere) this.isOutdated = true;
    this.changed();
  }

  updateOpenElsewhere(openSessions, checkedAt) {
    if (!this.isStarting && checkedAt >= this.processEndedAt) this.noteOpenElsewhere(openSessions);
  }

  async refuseWhenOpenElsewhere() {
    const openSessions = await this.services.listOpenSessions();
    if (!openSessions) throw new UserError(OPEN_STATE_UNKNOWN, 409);
    this.noteOpenElsewhere(openSessions);
    if (this.isOutdated && (this.isWorking || this.requests.list().length)) throw new UserError(WORKS_IN_TWO_PLACES, 409);
    if (this.isOpenElsewhere) throw new UserError(OPEN_ELSEWHERE, 409);
  }

  // ---------- the process ----------

  // Makes sure that there is a process that can get a prompt. Prompts that arrive meanwhile wait for the same answer,
  // so they keep their order.
  startProcess() {
    if (!this.processStart) {
      this.processStart = this.checkOrLaunch().finally(() => {
        this.processStart = null;
        this.updateIdleTimer();
      });
      this.updateIdleTimer();
    }
    return this.processStart;
  }

  async checkOrLaunch() {
    if (this.process && !this.isClosing) {
      await this.refuseWhenOpenElsewhere();
      if (this.isOutdated && !this.isClosing) this.endProcess();
    }
    if (!this.process || this.isClosing) await this.launch();
  }

  endProcess() {
    this.isClosing = true;
    this.input.end();
    this.process.close();
  }

  async launch() {
    if (this.isClosing) await this.processEnd;
    this.isStarting = true;
    this.changed();
    try {
      if (!fs.existsSync(this.saved.cwd)) throw new UserError('The folder of this session no longer exists.', 404);
      const isResumed = this.hasTranscript();
      if (isResumed) await this.refuseWhenOpenElsewhere();
      else if (!this.saved.isStartedHere) throw new UserError('This session does not exist in this folder.', 404);
      if (isResumed && !this.usage) await this.readNewestMessages();
      this.input = createPromptInput();
      const canUseTool = (toolName, input, options) => this.requests.ask(toolName, input, options);
      this.process = this.services.query({
        prompt: this.input.prompts,
        options: { ...buildOptions({ sessionId: this.id, isResumed, session: this.saved, effort: this.effort, canUseTool }), ...this.services.extraOptions }
      });
    } catch (error) {
      this.isStarting = false;
      this.changed();
      throw error;
    }
    this.services.log(`${this.id} Claude started`);
    this.processEnd = this.receive(this.process);
  }

  async receive(process) {
    let problem = null;
    try {
      for await (const message of process) this.handle(message);
    } catch (error) {
      problem = error;
    }
    this.processEnded(problem);
  }

  processEnded(problem) {
    const isUnexpected = !this.isClosing;
    this.services.log(`${this.id} Claude ended${isUnexpected ? ' unexpectedly' : ''}`);
    this.lastProcessId = this.process.pid;
    this.process = null;
    this.isOutdated = false;
    this.isClosing = false;
    this.isStarting = false;
    this.isWorking = false;
    this.processEndedAt = Date.now();
    this.backgroundTasks = [];
    if (isUnexpected) this.lastError = this.lastError || describeLostProcess(problem);
    // Claude never saw these prompts, so the page may send them again
    this.waitingPrompts.forEach((prompt, clientId) => {
      this.forgetPrompt(clientId);
      this.send({ type: 'error', clientId, message: NOT_READ });
    });
    this.waitingPrompts.clear();
    this.services.save();
    this.sendMessages(this.conversation.endTurn());
    this.conversation = createConversation({ isLive: true });
    this.requests.refuseAll();
    this.changed();
  }

  // The process ends after some time without work, or at once when the conversation went on elsewhere.
  // The next prompt starts it again.
  updateIdleTimer() {
    // While `processStart` runs, a prompt is on its way
    const isIdle = this.process && !this.processStart && !this.isClosing && !this.isStarting && !this.isWorking
      && !this.requests.list().length && !this.backgroundTasks.length;
    if (isIdle && this.isOutdated) this.endProcess();
    else if (isIdle && !this.idleTimer) {
      this.idleTimer = setTimeout(() => this.close(), this.services.idleMs);
    } else if (!isIdle && this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  // ---------- messages of Claude ----------

  handle(message) {
    // Subagents. Only the tool row that started them is shown.
    if (message.parent_tool_use_id) return;
    if (this.isStarting) {
      this.isStarting = false;
      this.changed();
    }
    if (message.user_message_uuids) this.promptsWereRead(message.user_message_uuids);
    switch (message.type) {
      case 'stream_event': return this.handleStream(message.event);
      case 'assistant': return this.handleAnswer(message);
      case 'user': return this.handleUserMessage(message);
      case 'result': return this.handleResult(message);
      case 'system': return this.handleSystemMessage(message);
      // Not in the type definitions of the SDK. Says exactly when a queued prompt was read.
      case 'command_lifecycle': return message.state !== 'queued' && this.promptsWereRead([message.command_uuid]);
      default: return undefined;
    }
  }

  promptsWereRead(clientIds) {
    const isNew = clientIds.filter(clientId => this.waitingPrompts.delete(clientId)).length > 0;
    if (isNew) this.changed();
  }

  // Claude also starts to work by itself, for example when a background task has finished
  startedWorking() {
    if (this.isWorking) return;
    this.isWorking = true;
    this.changed();
  }

  handleStream(event) {
    if (event.type === 'message_start') {
      this.startedWorking();
      this.streamedAnswer = { id: event.message.id, usage: event.message.usage, startedAt: this.lastMessageAt };
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta' && this.streamedAnswer) {
      this.send({ type: 'delta', ...this.conversation.appendText(this.streamedAnswer.id, event.delta.text) });
    }
    if (event.type === 'message_delta' && this.streamedAnswer) {
      const { usage, startedAt } = this.streamedAnswer;
      this.cacheMinutes = cacheMinutesOf(usage) || this.cacheMinutes || null;
      this.usage = toUsage({ ...usage, output_tokens: event.usage.output_tokens }, startedAt, this.cacheMinutes);
      this.changed();
    }
  }

  handleAnswer(message) {
    if (message.error) this.lastError = describeFailedAnswer(message);
    this.mustLogIn = isLoginProblem(message);
    this.addToConversation(message);
  }

  handleUserMessage(message) {
    this.lastMessageAt = new Date().toISOString();
    this.addToConversation(message);
  }

  addToConversation(message) {
    this.sendMessages(this.conversation.add(message));
    this.conversation.keepNewest(LIVE_MESSAGES_KEPT);
  }

  handleResult(result) {
    // Claude may have recovered from an earlier problem
    this.lastError = result.is_error ? this.lastError || describeFailedResult(result) : null;
    this.sendMessages(this.conversation.endTurn());
    this.isWorking = this.waitingPrompts.size > 0;
    this.changed();
    // A running process does not notice a new login
    if (this.mustLogIn) this.close();
  }

  handleSystemMessage(message) {
    if (message.subtype === 'init') this.saved.model = message.model;
    else if (message.subtype === 'background_tasks_changed') this.backgroundTasks = replaceBackgroundTasks(this.backgroundTasks, message.tasks, Date.now());
    else if (message.subtype === 'task_progress') this.backgroundTasks = addTaskProgress(this.backgroundTasks, message);
    else if (message.subtype === 'compact_boundary') this.handleCompaction(message);
    else if (message.subtype !== 'status') return;
    if (message.permissionMode) this.saved.mode = message.permissionMode;
    this.changed();
  }

  handleCompaction(message) {
    this.addToConversation(message);
    readFirstRequestTokens(this.filePath)
      .then(firstRequestTokens => {
        this.usage = toCompactedUsage(message.compact_metadata.post_tokens, firstRequestTokens);
        this.changed();
      })
      .catch(() => {});
  }
}

module.exports = Session;
