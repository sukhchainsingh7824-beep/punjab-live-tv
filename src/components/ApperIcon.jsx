import {
  PlayCircle,
  RefreshCw,
  Search,
  Tv,
  X,
} from 'lucide-react';

const icons = {
  PlayCircle,
  RefreshCw,
  Search,
  Tv,
  X,
};

export default function ApperIcon({ name, size = 20, className = '' }) {
  const Icon = icons[name] || Tv;
  return <Icon size={size} className={className} aria-hidden="true" />;
}
