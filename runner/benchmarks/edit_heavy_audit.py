"""Audit successful editor events against existing-file changes; do not infer missing events."""
import json
import sys
from pathlib import Path

def audit_paths(b):
    rows=[]
    def normalized(path):
     return path.removeprefix('/workspace/').removeprefix('./')
    for t in json.loads((b/'manifest.json').read_text())['tasks']:
     p=b/t['manifest'];m=json.loads(p.read_text());edited=set();starts={};writes=[]
     for line in (p.parent/'pi.events.redacted.jsonl').read_text().splitlines():
      e=json.loads(line)
      if e.get('type')=='tool_execution_start':starts[e['toolCallId']]=e
      if e.get('type')=='tool_execution_end' and not e.get('isError'):
       start=starts.get(e['toolCallId'],{});name=start.get('toolName');path=start.get('args',{}).get('path')
       if path and name=='edit':edited.add(normalized(path))
       if path and name=='write':writes.append(normalized(path))
     for f in p.parent.glob('telemetry/**/*.jsonl'):
      for line in f.read_text().splitlines():
       e=json.loads(line);payload=e.get('payload',{})
       if e['event_type']=='tool_call.completed' and payload.get('invocation_surface')=='cli' and payload.get('tool_name')=='edit' and payload.get('is_error') is False:
        edited.update(normalized(v['path']) for v in payload.get('feedback',{}).get('result',{}).get('files',[]))
     changed=[n for n,h in m['workspace_before'].items() if m['workspace_after'].get(n)!=h]
     unattributed=[n for n in changed if n not in edited]
     record={'task_id':t['task_id'],'condition':t['condition_id'],'edited_existing_files':sorted(edited),'changed_existing_files':changed,'changes_without_successful_editor_event':unattributed,'native_write_to_existing_file':[n for n in writes if n in m['workspace_before']]}
     rows.append(record)
     if unattributed or record['native_write_to_existing_file']:print(t['condition_id'],t['task_id'],'unattributed',unattributed,'existing writes',record['native_write_to_existing_file'])
    (b/'edit-path-audit.json').write_text(json.dumps({'tasks':rows},indent=2)+'\n')
    return rows


if __name__ == "__main__":
    audit_paths(Path(sys.argv[1]).resolve())
