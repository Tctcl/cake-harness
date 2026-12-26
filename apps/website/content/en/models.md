---
title: Connect a model
description: Use a provider key, a model on your own hardware, or a coding tool you already have.
---

There are three ways. You can use all of them side by side.

## A key from a provider

This works from every device, even when your computer is off.

1. Create an API key on your provider's website. Cake supports Anthropic, OpenAI, Google, DeepSeek, OpenRouter and OpenCode Go.
2. In Cake, open **Settings**, then **API keys**.
3. Choose **Add key**, paste it, and choose **Test key**.
4. Choose **Save key**.

![The API keys page in the settings](/docs/api-keys.png)

Your key is encrypted on the server. After saving, Cake only shows its last four characters.

:::note
Providers charge for what you use. Set a spending limit on their website if they offer one. A chat subscription such as ChatGPT Plus is usually not the same as an API key.
:::

## A model on your own hardware

Use this for Ollama, llama.cpp, vLLM and anything else that works like the OpenAI API.

1. Open **Settings**, then **API keys**, and go to the endpoints at the bottom.
2. Choose **Add endpoint** and pick a preset such as **Ollama**.
3. Check the address and enter the names of your models.
4. Choose **Save endpoint**.

:::caution
The Cake server opens this address, not your computer. `127.0.0.1` only works if the model runs on the same machine as Cake and Cake isn't inside Docker. Otherwise use an address that the server can reach.
:::

## A coding tool on your computer

If you already use a coding tool, Cake can run it for you. It keeps its own sign-in, so your existing plan works as before. Cake knows OpenCode, Claude Code, Codex, Antigravity, GitHub Copilot, Grok and Gemini.

1. Install the tool on your computer and sign in to it once.
2. [Connect the computer](/docs/connect-computer/) to Cake.
3. In the message box, choose that computer and then the tool.

Your computer has to be on for this.
