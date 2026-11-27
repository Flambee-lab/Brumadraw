(function () {
  function formatClock(date) {
    var parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kuala_Lumpur",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    }).formatToParts(date);
    var get = function (type) {
      var part = parts.find(function (item) { return item.type === type; });
      return part ? part.value : "";
    };
    return get("hour") + ":" + get("minute") + ":" + get("second") + " " + get("dayPeriod") + " MYT";
  }

  function tick() {
    var text = formatClock(new Date());
    document.querySelectorAll("[data-clock]").forEach(function (node) {
      node.textContent = text;
    });
  }

  tick();
  setInterval(tick, 1000);

  var burger = document.querySelector(".sb-burger");
  var sidebar = document.querySelector(".sb");
  var overlay = document.querySelector(".sb-overlay");

  if (burger && sidebar && overlay) {
    burger.addEventListener("click", function () {
      var open = burger.classList.toggle("is-open");
      sidebar.classList.toggle("is-open", open);
      burger.setAttribute("aria-expanded", open ? "true" : "false");
      burger.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      overlay.hidden = !open;
    });
  }

  var gallery = document.querySelector(".home-gallery");
  if (!gallery) return;

  var track = gallery.querySelector(".home-gallery-track");
  var slides = Array.prototype.slice.call(track.children);
  var dots = Array.prototype.slice.call(gallery.querySelectorAll(".home-gallery-dot"));
  var index = 0;
  var startX = 0;
  var delta = 0;
  var dragging = false;

  function go(next) {
    index = (next + slides.length) % slides.length;
    track.style.transform = "translate3d(" + (-index * 100) + "%, 0, 0)";
    slides.forEach(function (slide, slideIndex) {
      slide.setAttribute("aria-hidden", slideIndex === index ? "false" : "true");
    });
    dots.forEach(function (dot, dotIndex) {
      var active = dotIndex === index;
      dot.classList.toggle("is-active", active);
      dot.setAttribute("aria-current", active ? "true" : "false");
    });
  }

  dots.forEach(function (dot, dotIndex) {
    dot.addEventListener("click", function (event) {
      event.stopPropagation();
      go(dotIndex);
    });
  });

  gallery.addEventListener("pointerdown", function (event) {
    if (event.target.closest(".home-gallery-dots")) return;
    dragging = true;
    startX = event.clientX;
    delta = 0;
    track.classList.add("is-dragging");
    gallery.setPointerCapture(event.pointerId);
  });

  gallery.addEventListener("pointermove", function (event) {
    if (!dragging) return;
    delta = event.clientX - startX;
    track.style.transform = "translate3d(calc(" + (-index * 100) + "% + " + delta + "px), 0, 0)";
  });

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    track.classList.remove("is-dragging");
    if (delta > 48) go(index - 1);
    else if (delta < -48) go(index + 1);
    else go(index);
    delta = 0;
  }

  gallery.addEventListener("pointerup", endDrag);
  gallery.addEventListener("pointercancel", endDrag);
})();
