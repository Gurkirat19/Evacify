// 3D Animated Background (Three.js)
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("bgCanvas") });

renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

// Create Moving Stars
const starsGeometry = new THREE.BufferGeometry();
const starVertices = [];

for (let i = 0; i < 600; i++) {
    const x = (Math.random() - 0.5) * 2000;
    const y = (Math.random() - 0.5) * 2000;
    const z = (Math.random() - 0.5) * 2000;
    starVertices.push(x, y, z);
}

starsGeometry.setAttribute('position', new THREE.Float32BufferAttribute(starVertices, 3));

const starsMaterial = new THREE.PointsMaterial({ color: 0x00ffff });
const starField = new THREE.Points(starsGeometry, starsMaterial);
scene.add(starField);

camera.position.z = 5;

function animate() {
    requestAnimationFrame(animate);
    starField.rotation.y += 0.0005;
    renderer.render(scene, camera);
}
animate();
//bout page button
document.addEventListener("DOMContentLoaded", () => {
    const routeButton = document.querySelector(".cta-button");

    if (routeButton) {
        routeButton.addEventListener("click", () => {
            window.location.href = "index.html#map"; // Redirect to index.html and scroll to map
        });
    }
});

// Initialize Map
const map = L.map('map').setView([37.7749, -122.4194], 13);

// Load Map Tiles
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

// Get User Location
if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(position => {
        const userLat = position.coords.latitude;
        const userLng = position.coords.longitude;

        // User Marker
        L.marker([userLat, userLng]).addTo(map)
            .bindPopup("📍 You are here")
            .openPopup();

        // Center map
        map.setView([userLat, userLng], 14);
    }, () => {
        alert("⚠ Location access denied.");
    });
}


// Button Animation
gsap.from(".neon-button", { opacity: 0, y: -20, duration: 1, ease: "power1.inOut" });

document.getElementById('findRoute').addEventListener('click', async () => {
    const startLocation = document.getElementById('startLocation').value;
    const endLocation = document.getElementById('endLocation').value;

    if (!startLocation || !endLocation) {
        alert("⚠ Please enter both start and end locations.");
        return;
    }

    // Show loading effect
    const loader = document.getElementById("loader");
    loader.style.display = "flex"; 

    try {
        // Send request to Flask backend
        const response = await fetch("/", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ start: startLocation, end: endLocation })
        });

        const data = await response.text();
        
        // Replace the page content with the response (including the map)
        document.open();
        document.write(data);
        document.close();

    } catch (error) {
        console.error("Error fetching route:", error);
        alert("❌ Failed to fetch the escape route. Try again.");
    } finally {
        loader.style.display = "none"; // Hide loader
    }
});

document.addEventListener("DOMContentLoaded", () => {
    // Torch Effect (Ensure it works on all pages)
    let torch = document.getElementById("torch-effect");
    if (!torch) {
        torch = document.createElement("div");
        torch.id = "torch-effect";
        document.body.appendChild(torch);
    }

    document.addEventListener("mousemove", (e) => {
        torch.style.position = "fixed";
        torch.style.top = "0";
        torch.style.left = "0";
        torch.style.width = "100vw";
        torch.style.height = "100vh";
        torch.style.pointerEvents = "none";
        torch.style.background = `radial-gradient(circle at ${e.clientX}px ${e.clientY}px, 
            rgba(255, 255, 255, 0.2) 10%, rgba(0, 0, 0, 0.95) 50%)`;
    });
});



function startPathfinding() {
    const loader = document.getElementById("loader");
    loader.style.display = "flex"; // Ensure it's visible

    setTimeout(() => {
        loader.style.display = "none"; // Hide after pathfinding
        alert("Pathfinding complete!"); 
    }, 3000);
}
// Call this function when "Find My Escape Route" is clicked
document.querySelector(".cta-button").addEventListener("click", startPathfinding);

//cantact page functioning
document.addEventListener("DOMContentLoaded", () => {
    const contactForm = document.getElementById("contactForm");
    const successMessage = document.getElementById("successMessage");

    contactForm.addEventListener("submit", function(event) {
        event.preventDefault(); 

        // Show success message with animation
        successMessage.classList.remove("hidden");
        gsap.from(successMessage, { opacity: 0, y: -20, duration: 0.5 });

        // Hide the message after 3 seconds
        setTimeout(() => {
            gsap.to(successMessage, { opacity: 0, y: -20, duration: 0.5, onComplete: () => successMessage.classList.add("hidden") });
        }, 3000);

        // Optionally, clear the form fields
        contactForm.reset();
    });
});