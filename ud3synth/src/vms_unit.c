/*
 * Compiles the UD3's VMS.c unchanged and adds read-only access to its list of running blocks, so the editor can
 * highlight which block a previewed note is in.
 */
#include "VMS.c"

#include "nvm.h"

/** IDs of the blocks that are currently running (as in the uploaded map); returns how many were written */
uint32_t ud3synth_vms_active_blocks(uint16_t *out, uint32_t max) {
    uint32_t count = 0;
    if (VMS_listHead == NULL) {
        return 0;
    }
    DLLObject *curr = VMS_listHead->next;
    while (curr != VMS_listHead && count < max) {
        VMS_listDataObject *item = curr->data;
        const VMS_Block_t *block = item->block;
        if (block >= NVM_blocks && block < NVM_blocks + BLOCKMEM_SIZE / sizeof(VMS_Block_t)) {
            out[count++] = (uint16_t) (block - NVM_blocks);
        } else {
            /* One of the built-in default blocks (VMSDefaults.c) */
            out[count++] = 0xffff;
        }
        curr = curr->next;
    }
    return count;
}
