import Home from './pages/Home.jsx';
import FirebaseAdmin from './components/FirebaseAdmin.jsx';

export default function App() {
  return window.location.pathname === '/admin' ? <FirebaseAdmin /> : <Home />;
}
