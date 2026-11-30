const contents = document.querySelector('[data-toc]');
const mobileContents = contents.querySelector('details');
mobileContents.addEventListener('click', (event) => {
  if (event.target.closest('a')) mobileContents.open = false;
});

const links = [...contents.querySelectorAll('[data-toc-link]')];
const headings = [...document.querySelectorAll('.prose h2[id]')];
function updateContents() {
  const active = headings.findLast(heading => heading.getBoundingClientRect().top <= innerHeight * 0.25) ?? headings[0];
  for (const link of links) {
    if (link.dataset.tocLink === active.id) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
addEventListener('scroll', updateContents, { passive: true });
addEventListener('resize', updateContents);
updateContents();
