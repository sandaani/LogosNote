// Advanced vector search with better embeddings and semantic similarity

import type { Note } from "./notes";
import type { Settings } from "./settings";

// TF-IDF based embedding (better than simple char codes)
export function tfidfEmbedding(text: string, allTexts: string[] = []): number[] {
    const words = tokenize(text);
    const tf = computeTF(words);
    const idf = computeIDF(words, allTexts);

    // Create 128-dim vector using hash trick
    const vector = new Array(128).fill(0);

    for (const word of Object.keys(tf)) {
        const tfidf = tf[word] * (idf[word] || 1);
        const hash = simpleHash(word) % 128;
        vector[hash] += tfidf;
    }

    // L2 normalize
    const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
    return vector.map((v) => v / norm);
}

function tokenize(text: string): string[] {
    // Split on whitespace and punctuation, handle Chinese
    return text
        .toLowerCase()
        .replace(/[^\u4e00-\u9fa5a-z0-9]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 0);
}

function computeTF(words: string[]): Record<string, number> {
    const tf: Record<string, number> = {};
    for (const word of words) {
        tf[word] = (tf[word] || 0) + 1;
    }
    const max = Math.max(...Object.values(tf), 1);
    for (const word of Object.keys(tf)) {
        tf[word] = 0.5 + 0.5 * (tf[word] / max);
    }
    return tf;
}

function computeIDF(words: string[], allTexts: string[]): Record<string, number> {
    if (allTexts.length === 0) {
        return {};
    }

    const df: Record<string, number> = {};
    for (const text of allTexts) {
        const textWords = new Set(tokenize(text));
        for (const word of textWords) {
            df[word] = (df[word] || 0) + 1;
        }
    }

    const idf: Record<string, number> = {};
    const N = allTexts.length;
    for (const word of Object.keys(df)) {
        idf[word] = Math.log((N + 1) / (df[word] + 1)) + 1;
    }

    return idf;
}

function simpleHash(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    return Math.abs(hash);
}

// Cosine similarity
export function cosineSim(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

// Semantic search with ranking
export interface SearchResult {
    note: Note;
    score: number;
    highlights: string[];
}

export function semanticSearch(
    query: string,
    notes: Note[],
    limit: number = 10
): SearchResult[] {
    const allTexts = notes.map((n) => n.content);
    const queryEmbedding = tfidfEmbedding(query, allTexts);
    const queryWords = new Set(tokenize(query));

    const results: SearchResult[] = notes.map((note) => {
        // Compute embedding similarity
        const noteEmbedding = note.embedding || tfidfEmbedding(note.content, allTexts);
        const embeddingSim = cosineSim(queryEmbedding, noteEmbedding);

        // Keyword match boost
        const noteWords = tokenize(note.content);
        const matchingWords = noteWords.filter((w) => queryWords.has(w));
        const keywordBoost = matchingWords.length / Math.max(queryWords.size, 1) * 0.3;

        // Title match boost
        const titleWords = tokenize(note.title || "");
        const titleMatch = titleWords.some((w) => queryWords.has(w)) ? 0.2 : 0;

        // Extract highlights
        const highlights = extractHighlights(note.content, Array.from(queryWords));

        return {
            note,
            score: embeddingSim + keywordBoost + titleMatch,
            highlights,
        };
    });

    return results
        .filter((r) => r.score > 0.1)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}

function extractHighlights(content: string, queryWords: string[]): string[] {
    const sentences = content.split(/[。！？\n]/);
    const highlights: string[] = [];

    for (const sentence of sentences) {
        const lower = sentence.toLowerCase();
        if (queryWords.some((w) => lower.includes(w))) {
            if (sentence.trim().length > 0) {
                highlights.push(sentence.trim().slice(0, 100));
            }
        }
        if (highlights.length >= 2) break;
    }

    return highlights;
}

// Generate embeddings for all notes using AI or fallback
export async function generateAllEmbeddings(
    notes: Note[],
    settings: Settings,
    onProgress?: (current: number, total: number) => void
): Promise<Note[]> {
    const allTexts = notes.map((n) => n.content);
    const updatedNotes: Note[] = [];

    for (let i = 0; i < notes.length; i++) {
        const note = notes[i];

        if (!note.embedding) {
            // Try AI embedding first
            let embedding: number[] | null = null;

            if (settings.aiProvider === "ollama") {
                try {
                    const res = await fetch(`${settings.ollama.url}/api/embeddings`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            model: "nomic-embed-text",
                            prompt: note.content,
                        }),
                    });
                    if (res.ok) {
                        const data = await res.json();
                        embedding = data.embedding;
                    }
                } catch (e) {
                    // Fallback to TF-IDF
                }
            }

            if (!embedding) {
                embedding = tfidfEmbedding(note.content, allTexts);
            }

            updatedNotes.push({ ...note, embedding });
        } else {
            updatedNotes.push(note);
        }

        if (onProgress) {
            onProgress(i + 1, notes.length);
        }
    }

    return updatedNotes;
}

export function searchCurrentNotes(query: string, notes: Note[]): SearchResult[] {
    return query.trim() ? semanticSearch(query, notes) : [];
}
