"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { loadSettings, saveSettings, generateTitle, checkAIStatus, type Settings } from "@/lib/settings";
import { getTranslations, type Translations, type Locale } from "@/lib/i18n";
import {
  type Note,
  type Cluster,
  loadNotes,
  saveNotes,
  loadClusters,
  saveClusters,
  simpleEmbedding,
  clusterNotes,
  cosineSimilarity,
} from "@/lib/notes";
import { generateEmbedding, askMyBrain, describeImage } from "@/lib/ai";
import { searchCurrentNotes } from "@/lib/search";
import SettingsModal from "@/components/SettingsModal";

type ViewMode = "timeline" | "clusters" | "ask" | "search";

function groupNotesByDate(notes: Note[], locale: Locale) {
  const groups: { [key: string]: Note[] } = {};
  notes.forEach((note) => {
    const date = new Date(note.createdAt);
    const dateKey = date.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    if (!groups[dateKey]) groups[dateKey] = [];
    groups[dateKey].push(note);
  });
  return groups;
}

function formatRelativeTime(dateStr: string, t: Translations): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);

  if (diffMins < 1) return t.justNow;
  if (diffMins < 60) return t.minutesAgo(diffMins);
  if (diffHours < 24) return t.hoursAgo(diffHours);
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

export default function Home() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [aiStatus, setAiStatus] = useState<"checking" | "online" | "offline">("checking");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("timeline");
  const [isRecording, setIsRecording] = useState(false);
  const [askQuestion, setAskQuestion] = useState("");
  const [askAnswer, setAskAnswer] = useState("");
  const [isAsking, setIsAsking] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchResults = useMemo(
    () => searchCurrentNotes(searchQuery, notes),
    [searchQuery, notes],
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Load on mount
  useEffect(() => {
    const s = loadSettings();
    setSettings(s);
    setNotes(loadNotes());
    setClusters(loadClusters());
    checkAIStatus(s).then((ok) => setAiStatus(ok ? "online" : "offline"));
  }, []);

  // Update clusters when notes change
  useEffect(() => {
    if (notes.length >= 3) {
      const newClusters = clusterNotes(notes, Math.min(5, Math.ceil(notes.length / 3)));
      setClusters(newClusters);
      saveClusters(newClusters);
    }
  }, [notes]);

  useEffect(() => {
    if (settings) {
      checkAIStatus(settings).then((ok) => setAiStatus(ok ? "online" : "offline"));
    }
  }, [settings]);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  }, [inputValue]);

  const handleSettingsSave = useCallback((newSettings: Settings) => {
    setSettings(newSettings);
    saveSettings(newSettings);
  }, []);

  const createNote = useCallback(
    async (content: string, type: Note["type"] = "text", imageUrl?: string) => {
      if (!content.trim() || !settings) return;

      const newNote: Note = {
        id: crypto.randomUUID(),
        content: content.trim(),
        title: null,
        createdAt: new Date().toISOString(),
        type,
        imageUrl,
      };

      // Generate embedding
      const embedding =
        (await generateEmbedding(content, settings)) || simpleEmbedding(content);
      newNote.embedding = embedding;

      const updatedNotes = [newNote, ...notes];
      setNotes(updatedNotes);
      saveNotes(updatedNotes);

      // Generate title
      try {
        const title = await generateTitle(content, settings);
        const notesWithTitle = updatedNotes.map((n) =>
          n.id === newNote.id ? { ...n, title } : n
        );
        setNotes(notesWithTitle);
        saveNotes(notesWithTitle);
      } catch (error) {
        console.error("Failed to generate title:", error);
      }
    },
    [notes, settings]
  );

  const handleSubmit = useCallback(async () => {
    if (!inputValue.trim() || isProcessing) return;
    setIsProcessing(true);
    await createNote(inputValue, "text");
    setInputValue("");
    setIsProcessing(false);
  }, [inputValue, isProcessing, createNote]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit]
  );

  const handleDelete = useCallback(
    (id: string) => {
      const updatedNotes = notes.filter((n) => n.id !== id);
      setNotes(updatedNotes);
      saveNotes(updatedNotes);
    },
    [notes]
  );

  // Voice recording - offline mode with audio saving
  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());

        // Create audio blob and convert to base64
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onload = async () => {
          const audioUrl = reader.result as string;
          const timestamp = new Date().toLocaleTimeString(
            settings?.locale === "zh" ? "zh-CN" : "en-US",
            { hour: "2-digit", minute: "2-digit" }
          );
          const content = settings?.locale === "zh"
            ? `🎤 语音备忘录 (${timestamp})`
            : `🎤 Voice memo (${timestamp})`;
          await createNote(content, "voice", audioUrl);
        };
        reader.readAsDataURL(audioBlob);
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch (error) {
      console.error("Failed to start recording:", error);
      alert(settings?.locale === "zh" ? "请允许麦克风权限" : "Please allow microphone permission");
    }
  }, [createNote, settings?.locale]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  }, []);

  // Image upload
  const handleImageUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file || !settings) return;

      setIsProcessing(true);
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = (reader.result as string).split(",")[1];
        const imageUrl = reader.result as string;
        const description = await describeImage(base64, settings);
        await createNote(description, "image", imageUrl);
        setIsProcessing(false);
      };
      reader.readAsDataURL(file);
      e.target.value = "";
    },
    [settings, createNote]
  );

  // Ask My Brain
  const handleAsk = useCallback(async () => {
    if (!askQuestion.trim() || !settings || isAsking) return;

    setIsAsking(true);
    setAskAnswer("");

    // Find relevant notes using embedding similarity
    const questionEmbedding = simpleEmbedding(askQuestion);
    const relevantNotes = notes
      .filter((n) => n.embedding)
      .map((n) => ({
        note: n,
        similarity: cosineSimilarity(questionEmbedding, n.embedding!),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 5)
      .map((item) => item.note);

    const answer = await askMyBrain(askQuestion, relevantNotes, settings);
    setAskAnswer(answer);
    setIsAsking(false);
  }, [askQuestion, settings, notes, isAsking]);

  if (!settings) return null;

  const t = getTranslations(settings.locale);
  const groupedNotes = groupNotesByDate(notes, settings.locale);

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-border bg-background/80 backdrop-blur-sm">
        <div className="mx-auto max-w-3xl px-4 py-3">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-semibold tracking-tight">
              <span className="opacity-60">📝</span> {t.appName}
            </h1>
            <div className="flex items-center gap-3">
              <span
                className={`text-xs px-2 py-0.5 rounded-full ${aiStatus === "online"
                  ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                  : "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"
                  }`}
              >
                {aiStatus === "online" ? t.aiOnline : t.aiOffline}
              </span>
              <span className="text-sm text-secondary">{t.noteCount(notes.length)}</span>
              <button
                onClick={() => setShowSettings(true)}
                className="rounded-lg p-1.5 text-secondary hover:bg-hover"
                title={t.settings}
              >
                ⚙️
              </button>
            </div>
          </div>

          {/* View Mode Tabs */}
          <div className="mt-3 flex gap-2 flex-wrap">
            {(["timeline", "clusters", "search", "ask"] as ViewMode[]).map((mode) => (
              <button
                key={mode}
                onClick={() => setViewMode(mode)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${viewMode === mode
                  ? "bg-foreground text-background"
                  : "text-secondary hover:bg-hover"
                  }`}
              >
                {mode === "timeline"
                  ? settings.locale === "zh" ? "📅 时间线" : "📅 Timeline"
                  : mode === "clusters"
                    ? settings.locale === "zh" ? "📊 分组" : "📊 Groups"
                    : mode === "search"
                      ? settings.locale === "zh" ? "🔍 搜索" : "🔍 Search"
                      : settings.locale === "zh" ? "💬 问答" : "💬 Ask"}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-8">
        {/* Quick Capture */}
        {viewMode !== "ask" && (
          <div className="mb-8">
            <div className="group rounded-xl border border-border bg-background p-4 shadow-sm transition-shadow focus-within:border-accent focus-within:shadow-md">
              <textarea
                ref={textareaRef}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={`${t.placeholder} (${t.saveShortcut})`}
                className="w-full resize-none bg-transparent text-base outline-none placeholder:text-secondary/50"
                rows={1}
              />
              <div className="mt-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {/* Voice Button */}
                  <button
                    onClick={isRecording ? stopRecording : startRecording}
                    className={`rounded-lg p-2 transition-colors ${isRecording
                      ? "bg-red-500 text-white animate-pulse"
                      : "text-secondary hover:bg-hover"
                      }`}
                    title={settings.locale === "zh" ? "语音输入" : "Voice"}
                  >
                    🎤
                  </button>
                  {/* Image Button */}
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-lg p-2 text-secondary hover:bg-hover"
                    title={settings.locale === "zh" ? "图片输入" : "Image"}
                  >
                    🖼️
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                  />
                  <span className="text-xs text-secondary/60">
                    {aiStatus === "online" ? t.aiAutoTitle : t.markdownSupport}
                  </span>
                </div>
                <button
                  onClick={handleSubmit}
                  disabled={!inputValue.trim() || isProcessing}
                  className="rounded-lg bg-foreground px-4 py-1.5 text-sm font-medium text-background transition-opacity hover:opacity-80 disabled:opacity-40"
                >
                  {isProcessing ? t.saving : t.save}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Ask My Brain View */}
        {viewMode === "ask" && (
          <div className="space-y-6">
            <div className="rounded-xl border border-border bg-background p-4">
              <textarea
                value={askQuestion}
                onChange={(e) => setAskQuestion(e.target.value)}
                placeholder={
                  settings.locale === "zh"
                    ? "问我任何关于你笔记的问题..."
                    : "Ask anything about your notes..."
                }
                className="w-full resize-none bg-transparent text-base outline-none placeholder:text-secondary/50"
                rows={2}
              />
              <div className="mt-3 flex justify-end">
                <button
                  onClick={handleAsk}
                  disabled={!askQuestion.trim() || isAsking}
                  className="rounded-lg bg-foreground px-4 py-1.5 text-sm font-medium text-background transition-opacity hover:opacity-80 disabled:opacity-40"
                >
                  {isAsking
                    ? settings.locale === "zh" ? "思考中..." : "Thinking..."
                    : settings.locale === "zh" ? "提问" : "Ask"}
                </button>
              </div>
            </div>
            {askAnswer && (
              <div className="rounded-xl border border-accent/50 bg-accent/5 p-4">
                <p className="whitespace-pre-wrap text-[15px] leading-relaxed">
                  {askAnswer}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Timeline View */}
        {viewMode === "timeline" && (
          <div className="space-y-8">
            {Object.keys(groupedNotes).length === 0 ? (
              <div className="py-16 text-center">
                <p className="text-lg text-secondary">{t.noNotes}</p>
                <p className="mt-1 text-sm text-secondary/60">{t.noNotesHint}</p>
              </div>
            ) : (
              Object.entries(groupedNotes).map(([date, dateNotes]) => (
                <div key={date}>
                  <h2 className="mb-4 text-sm font-medium text-secondary">{date}</h2>
                  <div className="space-y-3">
                    {dateNotes.map((note) => (
                      <NoteCard
                        key={note.id}
                        note={note}
                        t={t}
                        onDelete={handleDelete}
                      />
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Clusters View */}
        {viewMode === "clusters" && (
          <div className="space-y-8">
            {clusters.length === 0 ? (
              <div className="py-16 text-center">
                <p className="text-lg text-secondary">
                  {settings.locale === "zh" ? "需要更多笔记来生成分组" : "Need more notes to generate groups"}
                </p>
              </div>
            ) : (
              clusters.map((cluster) => (
                <div key={cluster.id}>
                  <h2 className="mb-4 text-sm font-medium text-secondary">
                    📁 {cluster.name} ({cluster.noteIds.length})
                  </h2>
                  <div className="space-y-3">
                    {cluster.noteIds.map((noteId) => {
                      const note = notes.find((n) => n.id === noteId);
                      if (!note) return null;
                      return (
                        <NoteCard
                          key={note.id}
                          note={note}
                          t={t}
                          onDelete={handleDelete}
                        />
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Search View */}
        {viewMode === "search" && (
          <div className="space-y-6">
            <div className="rounded-xl border border-border bg-background p-4">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={settings.locale === "zh" ? "搜索笔记..." : "Search notes..."}
                className="w-full bg-transparent text-base outline-none placeholder:text-secondary/50"
              />
            </div>
            {searchResults.length > 0 ? (
              <div className="space-y-3">
                {searchResults.map((result) => (
                  <article
                    key={result.note.id}
                    className="rounded-lg border border-border bg-background p-4 hover:bg-hover"
                  >
                    <div className="flex items-center justify-between mb-2">
                      {result.note.title && (
                        <h3 className="font-medium">{result.note.title}</h3>
                      )}
                      <span className="text-xs text-secondary">
                        {Math.round(result.score * 100)}% {settings.locale === "zh" ? "相关" : "match"}
                      </span>
                    </div>
                    <p className="text-sm text-foreground/80 line-clamp-2">
                      {result.note.content}
                    </p>
                    {result.highlights.length > 0 && (
                      <p className="mt-2 text-xs text-accent">
                        ...{result.highlights[0]}...
                      </p>
                    )}
                  </article>
                ))}
              </div>
            ) : searchQuery ? (
              <p className="text-center text-secondary py-8">
                {settings.locale === "zh" ? "没有找到相关笔记" : "No matching notes"}
              </p>
            ) : (
              <p className="text-center text-secondary py-8">
                {settings.locale === "zh" ? "输入关键词搜索" : "Enter keywords to search"}
              </p>
            )}
          </div>
        )}
      </main>

      <SettingsModal
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        settings={settings}
        onSave={handleSettingsSave}
        t={t}
      />
    </div>
  );
}

function NoteCard({
  note,
  t,
  onDelete,
}: {
  note: Note;
  t: Translations;
  onDelete: (id: string) => void;
}) {
  return (
    <article className="group rounded-lg border border-border bg-background p-4 transition-colors hover:border-secondary/30 hover:bg-hover">
      {note.type === "image" && note.imageUrl && (
        <img
          src={note.imageUrl}
          alt="Note image"
          className="mb-3 max-h-48 rounded-lg object-cover"
        />
      )}
      {note.type === "voice" && note.imageUrl && (
        <audio
          src={note.imageUrl}
          controls
          className="mb-3 w-full"
        />
      )}
      {note.title && <h3 className="mb-2 font-medium leading-snug">{note.title}</h3>}
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">
        {note.content}
      </p>
      <div className="mt-3 flex items-center justify-between text-xs text-secondary/60">
        <div className="flex items-center gap-2">
          {note.type === "voice" && <span>🎤</span>}
          {note.type === "image" && <span>🖼️</span>}
          <time>{formatRelativeTime(note.createdAt, t)}</time>
        </div>
        <button
          onClick={() => onDelete(note.id)}
          className="opacity-0 group-hover:opacity-100 transition-opacity text-red-500 hover:text-red-600"
        >
          {t.delete}
        </button>
      </div>
    </article>
  );
}
