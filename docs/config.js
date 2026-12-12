window.PRACTICE_CLOUD = true;
window.PRACTICE_API = '';
if (!window.PRACTICE_API) {
  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('login');
    if (form) {
      form.onsubmit = event => event.preventDefault();
      form.querySelectorAll('input,select,button').forEach(el => el.disabled = true);
      document.getElementById('error').textContent = '收件服务尚未开通，请等老师通知后再提交。';
    }
    const teacher = document.querySelector('[data-action="teacher"]');
    if (teacher) teacher.disabled = true;
  });
}
