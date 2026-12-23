import {
    compareSettingNames, OTHER_SETTINGS_TITLE, settingGroupIndex, UD3_SETTING_GROUPS, UD3_SETTING_LABELS,
} from "../../common/UD3SettingGroups";
import {Hint} from "../TTWidgets";
import React from "react";
import {Button, Form, Tab, Tabs} from "react-bootstrap";
import {CoilID} from "../../common/constants";
import {getToMainIPCPerCoil} from "../../common/IPCConstantsToMain";
import {UD3ConfigOption, UD3ConfigType} from '../../common/IPCConstantsToRenderer';
import {TTConfig} from "../../common/TTConfig";
import {belowMinimum} from "../../common/UD3Minimums";
import {downloadJSON, uploadFile} from "../FileHelper";
import {commands} from "../ipc/commands";
import {processIPC} from "../ipc/IPCProvider";
import {TTComponent} from "../TTComponent";

export interface UD3ConfigProps {
    original: UD3ConfigOption[];
    close: () => any;
    ttConfig: TTConfig;
    coil: CoilID;
    // Called after the changes were sent; saved = also saved to EEPROM
    onSent?: (saved: boolean) => any;
    // Opens the setup assistant instead (step by step through the important settings)
    openAssistant?: () => any;
}

interface UD3ConfigState {
    activeTab: number;
    current: UD3ConfigOption[];
    search: string;
}

interface IndexedOption {
    option: UD3ConfigOption;
    index: number;
}

const TAB_NAMES = [...UD3_SETTING_GROUPS.map((group) => group.title), OTHER_SETTINGS_TITLE];

/** Settings in alphabetical order, whatever their order in the UD3's list */
function sortedByName(options: IndexedOption[]) {
    return [...options].sort((a, b) => compareSettingNames(a.option.name, b.option.name));
}

export class UD3Config extends TTComponent<UD3ConfigProps, UD3ConfigState> {
    constructor(props: UD3ConfigProps) {
        super(props);
        this.state = {
            activeTab: 0,
            current: this.props.original,
            search: '',
        };
    }

    public render() {
        const changed = this.getChangedCount();
        // Values Teslaterm never sends (common/UD3Minimums.ts)
        const invalid = this.state.current.filter((o) => belowMinimum(o.name, o.current)).length;
        return <div className={'tt-settings-panel'}>
            <header className={'tt-settings-header'}>
                <div>
                    <div className={'tt-settings-title'}>UD3 Settings</div>
                    <div className={'tt-settings-subtitle'}>
                        {this.state.current.length} parameters
                        {changed > 0 && <span className={'tt-settings-changed-count'}>{changed} changed</span>}
                    </div>
                </div>
            </header>

            <div className={'tt-settings-search'}>
                <span className={'tt-settings-search-icon'}>⌕</span>
                <Form.Control
                    type={'search'}
                    placeholder={'Search settings by name or description…'}
                    value={this.state.search}
                    onChange={(ev) => this.setState({search: ev.target.value})}
                />
                {this.state.search &&
                    <button className={'tt-settings-search-clear'} onClick={() => this.setState({search: ''})}>×</button>}
            </div>

            {this.state.search ? this.makeSearchResults() : this.makeTabs()}

            <footer className={'tt-settings-footer'}>
                <div className={'tt-settings-actions-secondary'}>
                    <Button variant={'outline-secondary'} size={'sm'} onClick={() => this.resetChanges()}>
                        Reset changes
                    </Button>
                    <Button variant={'outline-secondary'} size={'sm'} onClick={() => this.saveJSON()}>
                        Export JSON
                    </Button>
                    <Button variant={'outline-secondary'} size={'sm'} onClick={() => this.loadJSON()}>
                        Import JSON
                    </Button>
                    {this.props.openAssistant && <Button variant={'outline-primary'} size={'sm'}
                        title={'Go through the important settings step by step, with explanations'}
                        onClick={this.props.openAssistant}>
                        Setup assistant…
                    </Button>}
                </div>
                <div className={'tt-settings-actions-primary'}>
                    <Button variant={'link'} onClick={this.props.close}>
                        {changed > 0 ? 'Close without applying' : 'Close'}
                    </Button>
                    {invalid > 0 && <span className={'tt-setting-error'}>
                        {invalid === 1 ? 'One value is' : `${invalid} values are`} too low (marked)
                    </span>}
                    <Button
                        variant={'secondary'}
                        disabled={changed === 0 || invalid > 0}
                        title={'Send the changes to the UD3. They are lost when it is switched off, until saved to EEPROM.'}
                        onClick={() => this.sendAndClose()}
                    >Apply</Button>
                    <Button
                        variant={'primary'}
                        disabled={changed === 0 || invalid > 0}
                        title={'Send the changes and store them permanently in the UD3'}
                        onClick={() => this.sendAndSave()}
                    >Apply and save to EEPROM</Button>
                </div>
            </footer>
        </div>;
    }

    private makeTabs(): React.JSX.Element {
        const optionsByTab: IndexedOption[][] = [];
        this.state.current.forEach((option, index) => {
            const tab = settingGroupIndex(option.name);
            if (!optionsByTab[tab]) {
                optionsByTab[tab] = [];
            }
            optionsByTab[tab].push({index, option});
        });
        const tabs = optionsByTab.map((opts, tabIndex) => opts ? <Tab
            title={TAB_NAMES[tabIndex] || 'Unknown'}
            key={tabIndex}
            eventKey={String(tabIndex)}
        >
            <div className={'tt-settings-tab-scroll'}>
                {this.makeOptionGrid(sortedByName(opts))}
            </div>
        </Tab> : null);
        return <Tabs
            className={'tt-settings-tabs'}
            activeKey={String(this.state.activeTab)}
            onSelect={(key) => this.setState({activeTab: Number.parseInt(key, 10)})}
        >
            {...tabs}
        </Tabs>;
    }

    private makeSearchResults(): React.JSX.Element {
        const needle = this.state.search.trim().toLowerCase();
        const matches = this.state.current
            .map((option, index) => ({option, index}))
            .filter(({option}) =>
                option.name.toLowerCase().includes(needle) || option.help.toLowerCase().includes(needle) ||
                (UD3_SETTING_LABELS[option.name]?.label.toLowerCase().includes(needle) ?? false),
            );
        return <div className={'tt-settings-search-results'}>
            <div className={'tt-settings-section-heading'}>
                Search results <span>{matches.length}</span>
            </div>
            {matches.length === 0
                ? <div className={'tt-settings-empty'}>No settings match “{this.state.search}”.</div>
                : this.makeOptionGrid(sortedByName(matches))}
        </div>;
    }

    private makeOptionGrid(options: IndexedOption[]): React.JSX.Element {
        return <div className={'tt-settings-grid'}>
            {options.map((option) => this.makeOption(option))}
        </div>;
    }

    private makeOption(option: IndexedOption): React.JSX.Element {
        const original = this.props.original[option.index];
        const changed = original !== undefined && option.option.current !== original.current;
        const tooLow = belowMinimum(option.option.name, option.option.current);
        // A plain name with a hover hint, the UD3's name next to it
        const info = UD3_SETTING_LABELS[option.option.name];
        // A 0/1 setting as a switch (only if the UD3's range really is 0..1)
        const asSwitch = info?.kind === 'switch' && Number(option.option.min) === 0 && Number(option.option.max) === 1;
        const on = Number.parseFloat(option.option.current) !== 0;
        return <div className={'tt-setting-card' + (changed ? ' tt-setting-card-changed' : '')} key={option.index}>
            <div className={'tt-setting-card-header'}>
                {info ? <Hint hint={info.hint} className={'tt-setting-label-hint'}>
                    <label className={'tt-setting-name'} htmlFor={'tt-setting-' + option.index}>
                        {info.label} <span className={'tt-setting-raw-name'}>{option.option.name}</span>
                    </label>
                </Hint> : <label className={'tt-setting-name'} htmlFor={'tt-setting-' + option.index}>
                    {option.option.name}
                </label>}
                {changed && <span className={'tt-setting-modified'}>Changed</span>}
            </div>
            {asSwitch ? <Form.Check
                id={'tt-setting-' + option.index}
                type={'switch'}
                className={'tt-setting-switch'}
                label={on ? 'On' : 'Off'}
                checked={on}
                onChange={(ev: React.ChangeEvent<HTMLInputElement>) =>
                    this.updateOption(option.index, ev.target.checked ? '1' : '0')}
            /> : <Form.Control
                id={'tt-setting-' + option.index}
                type={UD3Config.getTypeFor(option.option.type)}
                value={option.option.current}
                isInvalid={!!tooLow}
                onChange={(ev: React.ChangeEvent<HTMLInputElement>) => this.updateOption(option.index, ev.target.value)}
            />}
            {tooLow && <div className={'tt-setting-error'}>{tooLow}</div>}
            <div className={'tt-setting-help'}>{option.option.help}</div>
            {asSwitch && <div className={'tt-setting-range'}>Off = 0, On = 1</div>}
            {option.option.type !== UD3ConfigType.TYPE_STRING && !asSwitch &&
                <div className={'tt-setting-range'}>
                    Range {option.option.min ?? '—'} … {option.option.max ?? '—'}{info?.unit ? ` ${info.unit}` : ''}
                </div>}
        </div>;
    }

    private updateOption(index: number, value: string) {
        const newValues = [...this.state.current];
        newValues[index] = {...newValues[index], current: value};
        this.setState({current: newValues});
    }

    private resetChanges() {
        this.setState({current: this.props.original.map(option => ({...option}))});
    }

    private getChangedCount() {
        return this.state.current.reduce((count, option, index) => {
            const original = this.props.original[index];
            return count + (original !== undefined && option.current !== original.current ? 1 : 0);
        }, 0);
    }

    private static getTypeFor(type: UD3ConfigType): string {
        switch (type) {
            case UD3ConfigType.TYPE_UNSIGNED:
            case UD3ConfigType.TYPE_SIGNED:
            case UD3ConfigType.TYPE_FLOAT:
                return 'number';
            case UD3ConfigType.TYPE_STRING:
                return 'text';
        }
    }

    private sendChanges() {
        const changed = this.state.current.filter((val, i) => {
            const original = this.props.original[i];
            return original !== undefined && val.current !== original.current;
        });
        const changeMap = new Map<string, string>();
        for (const option of changed) {
            changeMap.set(option.name, option.current);
        }
        processIPC.send(getToMainIPCPerCoil(this.props.coil).commands.setParms, changeMap);
    }

    private sendAndClose() {
        this.sendChanges();
        this.props.onSent?.(false);
        this.props.close();
    }

    private sendAndSave() {
        this.sendChanges();
        commands(this.props.coil).saveEEPROM();
        this.props.onSent?.(true);
        this.props.close();
    }

    private saveJSON() {
        const json = {};
        for (const option of this.state.current) {
            json[option.name] = option.current;
        }
        downloadJSON(json, 'ud3-config.json');
    }

    private async loadJSON() {
        const file = await uploadFile(['.json']);
        if (!file) {
            return;
        }
        try {
            const jsonData = JSON.parse(file.content);
            const newOptions = [...this.state.current];
            for (let i = 0; i < newOptions.length; ++i) {
                const newValue = jsonData[newOptions[i].name];
                if (newValue !== undefined) {
                    newOptions[i] = {...newOptions[i], current: newValue};
                }
            }
            this.setState({current: newOptions});
        } catch (e) {
            console.log('Failed to load data: ', e);
        }
    }
}
