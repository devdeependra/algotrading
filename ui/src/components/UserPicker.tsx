import { useEffect, useState } from 'react';
import { api } from '../api';
import type { User } from '../api';

interface Props {
  me: User;
  value: string;
  onChange: (userId: string) => void;
  label: string;
}

/** Admin-only selector for acting on another active user's resources. */
export function UserPicker({ me, value, onChange, label }: Props) {
  const [users, setUsers] = useState<User[]>([]);
  useEffect(() => {
    api.admin.users('active').then(setUsers).catch(() => setUsers([]));
  }, []);
  const manageable = users.filter((u) => u.id === me.id || u.role !== 'superadmin' && !(me.role === 'admin' && u.role === 'admin'));
  return (
    <label className="inline">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {manageable.map((u) => (
          <option key={u.id} value={u.id}>{u.id === me.id ? `${u.email} (you)` : u.email}</option>
        ))}
      </select>
    </label>
  );
}
