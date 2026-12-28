/** Which drag operation the held modifiers mean. */
export function dropDataAction(event: DragEvent): 'copy' | 'move' {
    return event.ctrlKey || event.metaKey ? 'copy' : 'move';
}
