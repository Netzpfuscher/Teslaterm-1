import {dialog} from "electron";
import {AppAnswer, AppQuestion} from "../../common/AppQuestion";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {mainWindow} from "../main_electron";
import {processIPC} from "./IPCProvider";

/*
 * Asks the user something in Teslaterm's own dialog (render/AppQuestionHost.tsx). If no window shows it within a
 * moment (no window, still loading), the system's message box asks instead.
 */

const SHOWN_TIMEOUT_MS = 2000;

let nextId = 1;
const waiting = new Map<number, {shown: boolean, resolve: (answer: {response: number, checked: boolean}) => any}>();
let listening = false;

function listen() {
    if (listening) {
        return;
    }
    listening = true;
    processIPC.on(IPC_CONSTANTS_TO_MAIN.questionAnswer, (answer: AppAnswer) => {
        const entry = waiting.get(answer.id);
        if (!entry) {
            return;
        }
        if (answer.response === undefined) {
            entry.shown = true;
        } else {
            waiting.delete(answer.id);
            entry.resolve({checked: !!answer.checked, response: answer.response});
        }
    });
}

async function askNatively(question: AppQuestion) {
    const options = {
        buttons: question.buttons,
        cancelId: question.cancelId,
        checkboxLabel: question.checkboxLabel,
        defaultId: question.defaultId,
        detail: question.detail,
        message: question.message,
        noLink: true,
        title: question.title,
        type: 'question' as const,
    };
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return {checked: result.checkboxChecked, response: result.response};
}

/** Asks in Teslaterm's dialog; the answer is the index of the button and whether the checkbox was ticked */
export async function askUser(question: Omit<AppQuestion, 'id'>): Promise<{response: number, checked: boolean}> {
    const full: AppQuestion = {...question, id: nextId++};
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) {
        return askNatively(full);
    }
    listen();
    return new Promise((resolve) => {
        waiting.set(full.id, {resolve, shown: false});
        processIPC.send(IPC_CONSTANTS_TO_RENDERER.askQuestion, full);
        setTimeout(() => {
            const entry = waiting.get(full.id);
            if (entry && !entry.shown) {
                waiting.delete(full.id);
                askNatively(full).then(resolve, () => resolve({checked: false, response: full.cancelId}));
            }
        }, SHOWN_TIMEOUT_MS);
    });
}
