/** Control IDs of the command-line controls exposed by the device. */
export const SERVICE_CONTROL = "CMDSVC";
export const COMMAND_CONTROL = "CMDCMD";
export const ARGUMENT_CONTROL = "CMDARG";
export const RUN_CONTROL = "CMDRUN";
/** Text control taking a whole command line, when the firmware reports `fw_ver`. */
export const COMMAND_LINE_CONTROL = "CMDLN";
/** Text control on which the firmware reports its capabilities as JSON. */
export const FW_CAP_CONTROL = "FW_CAP";
export const OUTPUT_CONTROL = "CMDRES";
/** Event-log controls whose lines are printed: the firmware's `CMDRES` and the original spec's `CMDEVT`. */
export const OUTPUT_CONTROLS: readonly string[] = [OUTPUT_CONTROL, "CMDEVT"];

/** Text controls of the file-transfer protocol (see docs/FILETRANSFER.md). */
export const FILE_QUERY_CONTROL = "CMDSFQ";
export const FILE_START_CONTROL = "CMDSFS";
export const FILE_BLOCK_CONTROL = "CMDSFB";
export const FILE_ABORT_CONTROL = "CMDSFA";
