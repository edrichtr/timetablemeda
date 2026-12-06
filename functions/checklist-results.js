const normalize = value => value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
const completed = new Set(['đạt', 'đạt yêu cầu', 'hoàn thành', 'đã hoàn thành', 'hoàn tất', 'đã hoàn tất',
  'đã làm', 'đã thực hiện', 'đã xong']);
const incomplete = new Set(['không đạt', 'không đạt yêu cầu', 'chưa hoàn thành', 'không hoàn thành',
  'chưa hoàn tất', 'chưa làm', 'chưa thực hiện', 'chưa xong']);

function assessChecklist(answers) {
  const assessment = { completed: 0, incomplete: 0 };
  for (const answer of answers) {
    if (answer.type === 'CHECKBOX' && answer.requiredChoices?.length && answer.selected) {
      const selected = new Set(answer.selected);
      for (const choice of new Set(answer.requiredChoices)) {
        assessment[selected.has(choice) ? 'completed' : 'incomplete']++;
      }
      continue;
    }
    const statuses = answer.type === 'GRID'
      ? (answer.rows || []).map(row => row.value)
      : ['MULTIPLE_CHOICE', 'LIST'].includes(answer.type) ? [answer.value] : [];
    for (const status of statuses.map(normalize)) {
      if (completed.has(status)) assessment.completed++;
      else if (incomplete.has(status)) assessment.incomplete++;
    }
  }
  return assessment;
}

function describeAnswer(answer) {
  if (answer.rows?.length) {
    return [answer.label, ...answer.rows.map(row => '  ' + row.label + ': ' + (row.value || '(bỏ trống)'))].join('\n');
  }
  return answer.label + ': ' + (answer.value || '(bỏ trống)');
}

module.exports = { assessChecklist, describeAnswer };
