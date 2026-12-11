// The prompts of one process as the endless stream that the SDK reads
function createPromptInput() {
  const waiting = [];
  let isEnded = false;
  let wake = () => {};

  async function* readPrompts() {
    while (!isEnded) {
      while (waiting.length) yield waiting.shift();
      if (!isEnded) await new Promise(resolve => { wake = resolve; });
    }
  }

  return {
    prompts: readPrompts(),
    add: prompt => {
      waiting.push(prompt);
      wake();
    },
    end: () => {
      isEnded = true;
      wake();
    }
  };
}

module.exports = { createPromptInput };
