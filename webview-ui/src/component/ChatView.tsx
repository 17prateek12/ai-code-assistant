import { useState, useEffect, useRef } from 'react';
import { vscode } from '../vscode';
import MessageBubble from './MessageBubble';

interface Message {
    role: "system" | "user" | "assistant";
    content: string;
    metrics?: {
        inputTokens: number;
        outputTokens: number;
        cost: number;
    };
}

interface ChatSession {
    id: string;
    title: string;
    messages: Message[];
    cost: number;
}

const ChatView = () => {
    const [sessions, setSessions] = useState<ChatSession[]>([]);
    const [activeSessionId, setActiveSessionId] = useState<string>("");
    const [showSessionsList, setShowSessionsList] = useState(false);
    
    // Settings state
    const [showSettings, setShowSettings] = useState(false);
    const [provider, setProvider] = useState<'anthropic' | 'openai'>('anthropic');
    const [model, setModel] = useState<string>('claude-haiku-4-5');
    const [anthropicKey, setAnthropicKey] = useState("");
    const [openaiKey, setOpenaiKey] = useState("");
    const [keyStatus, setKeyStatus] = useState<{ anthropic: boolean; openai: boolean }>({ anthropic: false, openai: false });

    // Chat state
    const [input, setInput] = useState("");
    const [isGenerating, setIsGenerating] = useState(false);
    const [error, setError] = useState("");
    
    const bottomRef = useRef<HTMLDivElement>(null);
    const sessionsRef = useRef<ChatSession[]>([]);
    const activeSessionIdRef = useRef<string>("");

    useEffect(() => {
        sessionsRef.current = sessions;
    }, [sessions]);

    useEffect(() => {
        activeSessionIdRef.current = activeSessionId;
    }, [activeSessionId]);

    // Initialize Webview connection
    useEffect(() => {
        vscode.postMessage({
            type: "webview-ready",
        });

        const handler = (event: MessageEvent) => {
            const message = event.data;

            if (message.type === "load-sessions") {
                const loaded: ChatSession[] = message.payload || [];
                if (loaded.length === 0) {
                    // Create default initial session
                    const defaultSession: ChatSession = {
                        id: `session_${Date.now()}`,
                        title: "Default Chat",
                        messages: [],
                        cost: 0
                    };
                    setSessions([defaultSession]);
                    setActiveSessionId(defaultSession.id);
                } else {
                    setSessions(loaded);
                    setActiveSessionId(loaded[0].id);
                }
            }

            if (message.type === "active-settings") {
                if (message.payload) {
                    setProvider(message.payload.provider || 'anthropic');
                    setModel(message.payload.model || 'claude-haiku-4-5');
                }
            }

            if (message.type === "api-keys-status") {
                if (message.payload) {
                    setKeyStatus(message.payload);
                }
            }

            if (message.type === "token") {
                setSessions((prev) => {
                    const currentId = activeSessionIdRef.current;
                    const updated = prev.map((session) => {
                        if (session.id !== currentId) return session;

                        const msgs = [...session.messages];
                        for (let i = msgs.length - 1; i >= 0; i--) {
                            if (msgs[i].role === "assistant") {
                                msgs[i] = {
                                    ...msgs[i],
                                    content: msgs[i].content + message.payload,
                                };
                                break;
                            }
                        }
                        return { ...session, messages: msgs };
                    });
                    return updated;
                });
            }

            if (message.type === "done") {
                setIsGenerating(false);
                const metrics = message.payload; // Contains { inputTokens, outputTokens, cost }
                
                setSessions((prev) => {
                    const currentId = activeSessionIdRef.current;
                    const updated = prev.map((session) => {
                        if (session.id !== currentId) return session;

                        const msgs = [...session.messages];
                        let updatedCost = session.cost;
                        
                        for (let i = msgs.length - 1; i >= 0; i--) {
                            if (msgs[i].role === "assistant") {
                                msgs[i] = {
                                    ...msgs[i],
                                    metrics: metrics || undefined
                                };
                                if (metrics?.cost) {
                                    updatedCost += metrics.cost;
                                }
                                break;
                            }
                        }
                        return { ...session, messages: msgs, cost: updatedCost };
                    });

                    // Save session state to workspaceState
                    vscode.postMessage({
                        type: "save-sessions",
                        payload: updated
                    });

                    return updated;
                });
            }

            if (message.type === "error") {
                setError(message.payload);
                setIsGenerating(false);
            }
        };

        window.addEventListener("message", handler);
        return () => window.removeEventListener("message", handler);
    }, []);

    // Scroll to bottom on new messages
    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [sessions, activeSessionId]);

    const activeSession = sessions.find(s => s.id === activeSessionId) || null;
    const messages = activeSession ? activeSession.messages : [];

    const handleSendMessage = () => {
        if (!input.trim() || isGenerating || !activeSessionId) return;

        setError("");
        setIsGenerating(true);

        const userMsg: Message = { role: "user", content: input };
        const assistantMsg: Message = { role: "assistant", content: "" };

        let sessionTitleUpdate = {};
        if (messages.length === 0) {
            // Set session title dynamically based on first prompt
            const snippet = input.length > 25 ? input.substring(0, 22) + "..." : input;
            sessionTitleUpdate = { title: snippet };
        }

        const updatedMessages = [...messages, userMsg];

        setSessions((prev) => {
            const updated = prev.map((session) => {
                if (session.id !== activeSessionId) return session;
                return {
                    ...session,
                    ...sessionTitleUpdate,
                    messages: [...updatedMessages, assistantMsg]
                };
            });
            return updated;
        });

        vscode.postMessage({
            type: "chat",
            payload: {
                messages: updatedMessages
            }
        });

        setInput("");
    };

    const handleCreateNewSession = () => {
        const newSession: ChatSession = {
            id: `session_${Date.now()}`,
            title: `Chat ${sessions.length + 1}`,
            messages: [],
            cost: 0
        };
        const updated = [newSession, ...sessions];
        setSessions(updated);
        setActiveSessionId(newSession.id);
        setShowSessionsList(false);
        vscode.postMessage({ type: "save-sessions", payload: updated });
    };

    const handleDeleteSession = (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        const updated = sessions.filter(s => s.id !== id);
        if (updated.length === 0) {
            const defaultSession: ChatSession = {
                id: `session_${Date.now()}`,
                title: "Default Chat",
                messages: [],
                cost: 0
            };
            updated.push(defaultSession);
        }
        setSessions(updated);
        if (activeSessionId === id) {
            setActiveSessionId(updated[0].id);
        }
        vscode.postMessage({ type: "save-sessions", payload: updated });
    };

    const handleSaveSettings = () => {
        const payload: any = {
            provider,
            model,
            keys: {}
        };
        if (anthropicKey.trim()) payload.keys.anthropic = anthropicKey.trim();
        if (openaiKey.trim()) payload.keys.openai = openaiKey.trim();

        vscode.postMessage({
            type: "update-settings",
            payload
        });

        setAnthropicKey("");
        setOpenaiKey("");
        setShowSettings(false);
    };

    // Calculate total accumulated costs across all sessions
    const totalCost = sessions.reduce((acc, curr) => acc + curr.cost, 0);

    const modelOptions = provider === 'openai' 
        ? ['gpt-4o-mini'] 
        : ['claude-haiku-4-5'];

    return (
        <div className='h-screen flex flex-col bg-[#0f0f11] text-slate-100 font-sans text-xs relative overflow-hidden'>
            {/* Header Toolbar */}
            <div className='flex items-center justify-between px-3 py-2 bg-[#1a1a24] border-b border-slate-800 shadow-md relative z-20'>
                <div className='flex items-center gap-1.5'>
                    <button 
                        onClick={() => { setShowSessionsList(!showSessionsList); setShowSettings(false); }}
                        className={`p-1.5 rounded-md transition-colors ${showSessionsList ? 'bg-indigo-600/80 text-white' : 'hover:bg-slate-800 text-slate-400 hover:text-slate-200'}`}
                        title="Chat History"
                    >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    </button>
                    <span className='font-semibold text-slate-300 truncate max-w-[120px]'>
                        {activeSession?.title}
                    </span>
                </div>

                <div className='flex items-center gap-1.5'>
                    <button 
                        onClick={handleCreateNewSession}
                        className='p-1.5 rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors'
                        title="New Chat"
                    >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                        </svg>
                    </button>
                    <button 
                        onClick={() => { setShowSettings(!showSettings); setShowSessionsList(false); }}
                        className={`p-1.5 rounded-md transition-colors ${showSettings ? 'bg-indigo-600/80 text-white' : 'hover:bg-slate-800 text-slate-400 hover:text-slate-200'}`}
                        title="Settings"
                    >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                    </button>
                </div>
            </div>

            {/* Dropdown Drawer: Sessions List */}
            {showSessionsList && (
                <div className='absolute top-[37px] left-0 right-0 bg-[#16161f] border-b border-slate-800 shadow-xl max-h-[250px] overflow-y-auto p-2 z-15 animate-fade-in'>
                    <div className='text-xs font-semibold text-slate-400 px-2 py-1 mb-1.5 flex justify-between items-center'>
                        <span>CHAT LIST</span>
                        <span className='text-[10px] text-slate-500'>Accumulated: ${totalCost.toFixed(4)}</span>
                    </div>
                    {sessions.map((s) => (
                        <div 
                            key={s.id}
                            onClick={() => { setActiveSessionId(s.id); setShowSessionsList(false); }}
                            className={`flex items-center justify-between p-2 rounded-md cursor-pointer transition-all mb-1 ${s.id === activeSessionId ? 'bg-slate-800/80 border border-slate-700/50' : 'hover:bg-slate-900/60'}`}
                        >
                            <div className='flex flex-col truncate pr-2'>
                                <span className={`font-medium ${s.id === activeSessionId ? 'text-indigo-400' : 'text-slate-300'}`}>{s.title}</span>
                                <span className='text-[10px] text-slate-500'>{s.messages.length} messages • ${s.cost.toFixed(4)}</span>
                            </div>
                            <button 
                                onClick={(e) => handleDeleteSession(s.id, e)}
                                className='p-1 rounded text-slate-500 hover:text-red-400 hover:bg-slate-800 transition-colors'
                                title="Delete Session"
                            >
                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {/* Dropdown Drawer: Settings Panel */}
            {showSettings && (
                <div className='absolute top-[37px] left-0 right-0 bg-[#16161f] border-b border-slate-800 shadow-xl p-3.5 z-15 flex flex-col gap-3 animate-fade-in'>
                    <div className='text-xs font-semibold text-slate-300 border-b border-slate-800 pb-1.5'>
                        ⚙️ AI PROVIDER CONFIGURATION
                    </div>

                    <div className='flex flex-col gap-1'>
                        <label className='text-[10px] font-semibold text-slate-400'>PROVIDER</label>
                        <select 
                            value={provider} 
                            onChange={(e) => {
                                const prov = e.target.value as 'anthropic' | 'openai';
                                setProvider(prov);
                                setModel(prov === 'openai' ? 'gpt-4o-mini' : 'claude-haiku-4-5');
                            }}
                            className='bg-[#22222f] border border-slate-800 rounded p-1 text-slate-200 outline-none'
                        >
                            <option value="anthropic">Anthropic Claude</option>
                            <option value="openai">OpenAI GPT</option>
                        </select>
                    </div>

                    <div className='flex flex-col gap-1'>
                        <label className='text-[10px] font-semibold text-slate-400'>MODEL</label>
                        <select 
                            value={model} 
                            onChange={(e) => setModel(e.target.value)}
                            className='bg-[#22222f] border border-slate-800 rounded p-1 text-slate-200 outline-none'
                        >
                            {modelOptions.map((opt) => (
                                <option key={opt} value={opt}>{opt}</option>
                            ))}
                        </select>
                    </div>

                    <div className='flex flex-col gap-1.5 mt-1'>
                        <label className='text-[10px] font-semibold text-slate-400 flex items-center justify-between'>
                            <span>ANTHROPIC API KEY</span>
                            <span className={keyStatus.anthropic ? 'text-green-400' : 'text-slate-500'}>
                                {keyStatus.anthropic ? '✓ Saved' : '✕ Missing'}
                            </span>
                        </label>
                        <input 
                            type="password" 
                            value={anthropicKey} 
                            placeholder={keyStatus.anthropic ? "••••••••••••••••••••" : "Paste API Key..."}
                            onChange={(e) => setAnthropicKey(e.target.value)}
                            className='bg-[#22222f] border border-slate-800 rounded p-1 px-2 text-slate-200 outline-none'
                        />
                    </div>

                    <div className='flex flex-col gap-1.5'>
                        <label className='text-[10px] font-semibold text-slate-400 flex items-center justify-between'>
                            <span>OPENAI API KEY</span>
                            <span className={keyStatus.openai ? 'text-green-400' : 'text-slate-500'}>
                                {keyStatus.openai ? '✓ Saved' : '✕ Missing'}
                            </span>
                        </label>
                        <input 
                            type="password" 
                            value={openaiKey} 
                            placeholder={keyStatus.openai ? "••••••••••••••••••••" : "Paste API Key..."}
                            onChange={(e) => setOpenaiKey(e.target.value)}
                            className='bg-[#22222f] border border-slate-800 rounded p-1 px-2 text-slate-200 outline-none'
                        />
                    </div>

                    <button 
                        onClick={handleSaveSettings}
                        className='bg-indigo-600 hover:bg-indigo-500 font-semibold p-1.5 rounded text-white text-center mt-1.5 transition-colors shadow'
                    >
                        Save Settings
                    </button>
                </div>
            )}

            {/* Chat Messages Body */}
            <div className='flex-1 overflow-y-auto p-3 flex flex-col space-y-3.5 scrollbar-thin scrollbar-thumb-slate-800'>
                {messages.length === 0 ? (
                    <div className='flex-1 flex flex-col items-center justify-center text-center p-6 text-slate-500 gap-1.5'>
                        <svg className="w-10 h-10 text-slate-700 animate-pulse" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                        </svg>
                        <span className='font-medium text-slate-400'>No messages in this chat session</span>
                        <span className='text-[10px] max-w-[200px]'>Type a query below or select a command from the prompt guide.</span>
                    </div>
                ) : (
                    messages.map((msg, i) => (
                        <div key={i} className='flex flex-col'>
                            <MessageBubble message={msg} />
                            
                            {/* Cost Tracker under assistant bubbles */}
                            {msg.role === "assistant" && msg.metrics && (
                                <div className='text-[9px] text-slate-500 px-2 mt-0.5 self-start flex items-center gap-1.5'>
                                    <span>In: {msg.metrics.inputTokens}</span>
                                    <span>•</span>
                                    <span>Out: {msg.metrics.outputTokens}</span>
                                    <span>•</span>
                                    <span className='text-indigo-400 font-medium'>Cost: ${msg.metrics.cost.toFixed(5)}</span>
                                </div>
                            )}
                        </div>
                    ))
                )}
                <div ref={bottomRef} />
            </div>

            {/* Error Message */}
            {error && (
                <div className='mx-3 p-2 bg-red-950/40 border border-red-900/40 rounded text-red-400 text-[10px] leading-relaxed mb-2 animate-fade-in'>
                    {error}
                </div>
            )}

            {/* Input Bar Footer */}
            <div className='p-3 bg-[#13131c] border-t border-slate-800 flex gap-2 items-center relative z-20 shadow-lg'>
                <input
                    disabled={isGenerating}
                    value={input}
                    type='text'
                    placeholder={isGenerating ? "AI is typing..." : `Message ${model}...`}
                    className='h-8.5 flex-1 px-3 text-slate-200 bg-[#22222f] border border-slate-800 rounded-lg outline-none focus:border-indigo-600 transition-all placeholder-slate-500'
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleSendMessage(); }}
                />
                <button
                    disabled={isGenerating}
                    onClick={handleSendMessage}
                    className='h-8.5 w-8.5 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-600 rounded-lg flex items-center justify-center text-white transition-colors cursor-pointer'
                >
                    {isGenerating ? (
                        <div className="flex gap-1 items-center justify-center">
                            <span className="w-1 h-1 bg-white rounded-full animate-bounce" />
                            <span className="w-1 h-1 bg-white rounded-full animate-bounce [animation-delay:0.15s]" />
                            <span className="w-1 h-1 bg-white rounded-full animate-bounce [animation-delay:0.3s]" />
                        </div>
                    ) : (
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="2.5" stroke="currentColor" className="w-4 h-4">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 12 3 3l18 9-18 9 3-9Zm0 0h7" />
                        </svg>
                    )}
                </button>
            </div>

            {/* Footer Cost Overlay */}
            {activeSession && activeSession.cost > 0 && (
                <div className='bg-[#16161f] border-t border-slate-800/60 px-3 py-1 text-[9px] text-slate-400 flex items-center justify-between'>
                    <span>Current Session Cost:</span>
                    <span className='font-semibold text-indigo-400'>${activeSession.cost.toFixed(5)}</span>
                </div>
            )}
        </div>
    );
};

export default ChatView;