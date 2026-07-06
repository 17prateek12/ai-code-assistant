import { AnthropicProvider } from "./anthropic";
import { OpenAIProvider } from "./openai";
import { AIProvider } from "../share/types/types";

export class ProviderManager {
    private provider: AIProvider;

    constructor(apiKey: string, providerType: 'anthropic' | 'openai' = 'anthropic', model?: string) {
        if (providerType === 'openai') {
            this.provider = new OpenAIProvider(apiKey, model || 'gpt-4o-mini');
        } else {
            this.provider = new AnthropicProvider(apiKey, model || 'claude-3-5-sonnet-20241022');
        }
    }

    getProvider(): AIProvider {
        return this.provider;
    }
}