/*
 * A question from the main process, shown as a dialog in Teslaterm's own style (render/AppQuestionHost.tsx) instead
 * of the system's message box (main/ipc/AppQuestion.ts).
 */

export interface AppQuestion {
    id: number;
    title: string;
    message: string;
    detail?: string;
    buttons: string[];
    // The highlighted button
    defaultId: number;
    // Escape / closing the dialog answers this
    cancelId: number;
    // Optional checkbox under the text
    checkboxLabel?: string;
}

export interface AppAnswer {
    id: number;
    // undefined: the question is shown (sent at once, so the main process knows a window took it)
    response?: number;
    checked?: boolean;
}
